import { afterEach, describe, expect, it } from "vitest";
import {
  BASE,
  credentialWithRoutes,
  get,
  makeHarness,
  NOVA,
  OTHER,
  post,
  sessionHeader,
  STATIC_NO_FAILOVER,
  TEST_DATABASE_URL,
  type Harness,
  type StoreKind,
} from "../fixtures/api.ts";
import { SESSION_COOKIE } from "../../lib/auth/session.ts";

/**
 * M7a: read API, KPI ↔ drill-down ↔ source-record reconciliation, roles, CSRF and isolation —
 * through the real HTTP handler on every PaymentStore implementation.
 */
const KINDS: Array<{ kind: StoreKind; enabled: boolean }> = [
  { kind: "memory", enabled: true },
  { kind: "postgres", enabled: Boolean(TEST_DATABASE_URL) },
];

for (const { kind, enabled } of KINDS) {
  describe.skipIf(!enabled)(`M7a analytics + read API (${kind} store)`, () => {
    let h: Harness;
    afterEach(async () => {
      await h?.close();
    });

    const cookieGet = (path: string, userId: string) =>
      new Request(`${BASE}${path}`, { headers: { cookie: sessionHeader(h, userId) } });
    const cookiePost = (
      path: string,
      userId: string,
      body: unknown,
      extra: Record<string, string> = {},
    ) =>
      post(path, null, body, `idem_${Math.random().toString(36).slice(2)}`, {
        cookie: sessionHeader(h, userId),
        origin: "http://localhost",
        ...extra,
      });

    /** A varied, real set of payments: plain, failover-recovered, lost response, declines, no route, captures. */
    async function populate() {
      h = await makeHarness(kind, {
        policy: { ...STATIC_NO_FAILOVER, strategy: "static_failover", retry_budget: 1 },
      });
      const ab = credentialWithRoutes(h, ["psp_a", "psp_b"])!;
      const others = h.credentials.filter((c) => c.status === "active").slice(0, 30);
      const expired = h.credentials.find((c) => c.status === "expired")!;
      const created: string[] = [];
      let i = 0;
      const create = async (
        credential_id: string,
        setup?: (id: string) => void,
        amount = 10_000,
      ) => {
        const id = `pay_m7${kind[0]}${String(++i).padStart(4, "0")}`;
        h.nextPaymentId(id);
        setup?.(id);
        const r = await h.handler(
          post(
            "/payments",
            h.key,
            { order_id: `order_${id}`, amount_minor: amount, currency: "USD", credential_id },
            `idem_${id}`,
          ),
        );
        h.clock.advance(1_000);
        created.push(id);
        return { id, status: r.status, body: await r.json() };
      };
      for (const c of others) await create(c.credential_id, undefined, 1_000 + i * 137);
      for (let k = 0; k < 3; k++)
        await create(ab.credential_id, (id) =>
          h.inject(id, "psp_a", { kind: "technical_failure" }),
        );
      await create(ab.credential_id, (id) =>
        h.inject(id, "psp_a", { kind: "approved_then_response_lost" }),
      );
      if (expired) await create(expired.credential_id);
      // capture the first five authorized payments (one partially)
      let captured = 0;
      for (const id of created) {
        const p = await h.store.getPayment(NOVA, id);
        if (p?.status === "authorized" && captured < 5) {
          await h.handler(
            post(
              `/payments/${id}/capture`,
              h.key,
              captured === 0 ? { amount_minor: 500 } : {},
              `cap_${id}`,
            ),
          );
          captured++;
        }
      }
      return created;
    }

    it("summary KPIs reconcile with drill-down lists and with raw store rows", async () => {
      const ids = await populate();
      const s = await (await h.handler(get("/analytics/summary", h.key))).json();
      expect(s.summary.payment_requests).toBe(ids.length);
      expect(s.sample.payments).toBe(ids.length);

      // drill-down list totals == KPI numerators (same facts, same predicates)
      const total = async (drill: string) =>
        (await (await h.handler(get(`/payments?drill=${drill}&limit=1`, h.key))).json()).total;
      expect(await total("authorized")).toBe(s.summary.eventual_auth_rate.numerator);
      expect(await total("first_attempt_authorized")).toBe(
        s.summary.first_attempt_auth_rate.numerator,
      );
      expect(await total("routed")).toBe(s.summary.first_attempt_auth_rate.denominator);
      expect(await total("recovered")).toBe(s.summary.retry_recovery_rate.numerator);
      expect(await total("retried")).toBe(s.summary.retry_recovery_rate.denominator);
      expect(await total("pending")).toBe(s.summary.pending_payments);
      expect(await total("not_routed")).toBe(s.summary.not_routed);
      expect(await total("duplicate")).toBe(0);

      // recompute from source records, independent of the facts query
      let authorized = 0;
      let attemptsSubmitted = 0;
      let approved = 0;
      let captured = 0;
      for (const id of ids) {
        const p = (await h.store.getPayment(NOVA, id))!;
        const atts = await h.store.listAttempts(NOVA, id);
        if (atts.some((a) => a.status === "authorized")) authorized++;
        const sub = atts.filter(
          (a) => a.status !== "intent_recorded" && a.status !== "rejected_not_executed",
        );
        attemptsSubmitted += sub.length;
        approved += sub.filter((a) => a.status === "authorized").length;
        captured += p.amount_captured_minor;
      }
      expect(s.summary.eventual_auth_rate.numerator).toBe(authorized);
      expect(s.summary.attempt_approval_rate).toMatchObject({
        numerator: approved,
        denominator: attemptsSubmitted,
      });
      expect(s.summary.captured_volume).toBe(captured); // all USD
      expect(s.summary.retry_recovery_rate.numerator).toBeGreaterThanOrEqual(1);
      expect(s.summary.unknown_outcome_rate.numerator).toBeGreaterThanOrEqual(1);
      expect(s.summary.duplicate_auth_rate.numerator).toBe(0);

      // processor breakdown is attempt-based and sums to the same attempts
      const procs = await (await h.handler(get("/analytics/breakdown?by=processor", h.key))).json();
      expect(procs.rows.reduce((t: number, r: { attempts: number }) => t + r.attempts, 0)).toBe(
        attemptsSubmitted,
      );
      // region breakdown sums to all payments
      const region = await (await h.handler(get("/analytics/breakdown?by=region", h.key))).json();
      expect(region.rows.reduce((t: number, r: { payments: number }) => t + r.payments, 0)).toBe(
        ids.length,
      );

      // a filtered KPI equals its filtered list
      const fs = await (await h.handler(get("/analytics/summary?processor=psp_b", h.key))).json();
      expect(await total("routed&processor=psp_b")).toBe(fs.summary.payment_requests);
    });

    it("payment list paginates newest first; CSV export matches the list", async () => {
      const ids = await populate();
      const p1 = await (await h.handler(get("/payments?limit=10", h.key))).json();
      expect(p1.data).toHaveLength(10);
      expect(p1.total).toBe(ids.length);
      expect(p1.data[0].created_at >= p1.data[9].created_at).toBe(true);
      const p2 = await (
        await h.handler(get(`/payments?limit=10&cursor=${p1.next_cursor}`, h.key))
      ).json();
      expect(p2.data[0].id).not.toBe(p1.data[0].id);
      const csv = await h.handler(get("/payments?format=csv", h.key));
      expect(csv.headers.get("content-type")).toContain("text/csv");
      const lines = (await csv.text()).trim().split("\r\n");
      expect(lines[0]!.startsWith("id,order_id,amount_minor")).toBe(true);
      expect(lines).toHaveLength(ids.length + 1);
    });

    it("trace returns decisions, attempts, timeline with offsets, and is scoped", async () => {
      await populate();
      const recovered = (
        await (await h.handler(get("/payments?drill=recovered&limit=1", h.key))).json()
      ).data[0];
      const t = await (await h.handler(get(`/payments/${recovered.id}/trace`, h.key))).json();
      expect(t.recovered_by_retry).toBe(true);
      expect(t.attempts.map((a: { status: string }) => a.status)).toEqual([
        "confirmed_failure",
        "authorized",
      ]);
      expect(t.routing_decisions).toHaveLength(2);
      expect(t.routing_decisions[1].retry.failed_processor).toBe("psp_a");
      expect(t.timeline.every((e: { t_ms: number }) => e.t_ms >= 0)).toBe(true);
      expect(t.credential).not.toHaveProperty("pan");
      expect((await h.handler(get(`/payments/${recovered.id}/trace`, h.otherKey))).status).toBe(
        404,
      );
    });

    it("validates filters and rejects unknown query fields", async () => {
      await populate();
      expect((await h.handler(get("/analytics/summary?region=MARS", h.key))).status).toBe(400);
      expect((await h.handler(get("/analytics/summary?bogus=1", h.key))).status).toBe(400);
      expect((await h.handler(get("/analytics/breakdown?by=nope", h.key))).status).toBe(400);
      expect((await h.handler(get("/payments?drill=everything", h.key))).status).toBe(400);
    });

    it("sessions: sign-in sets an HttpOnly SameSite cookie; /me reports role and permissions", async () => {
      await populate();
      const r = await h.handler(
        post("/session", null, { user_id: "usr_demo_viewer" }, undefined, {
          origin: "http://localhost",
        }),
      );
      expect(r.status).toBe(200);
      const cookie = r.headers.get("set-cookie")!;
      expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE}=`));
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
      const me = await (await h.handler(cookieGet("/me", "usr_demo_viewer"))).json();
      expect(me).toMatchObject({ kind: "session", role: "viewer", scope: NOVA });
      expect(me.permissions).toEqual(["read", "export"]);
      const unknown = await h.handler(
        post("/session", null, { user_id: "usr_nobody" }, undefined, {
          origin: "http://localhost",
        }),
      );
      expect(unknown.status).toBe(401);
      const crossSite = await h.handler(
        post("/session", null, { user_id: "usr_demo_admin" }, undefined, {
          origin: "http://evil.example",
        }),
      );
      expect(crossSite.status).toBe(403);
      const keyMe = await (await h.handler(get("/me", h.key))).json();
      expect(keyMe.role).toBe("integration");
    });

    it("roles are enforced server-side for every mutating payment endpoint", async () => {
      const ids = await populate();
      const cred = h.credentials.find((c) => c.status === "active")!;
      const body = (id: string) => ({
        order_id: `order_${id}`,
        amount_minor: 1000,
        currency: "USD",
        credential_id: cred.credential_id,
      });
      expect((await h.handler(cookieGet("/analytics/summary", "usr_demo_viewer"))).status).toBe(
        200,
      );
      const v = await h.handler(cookiePost("/payments", "usr_demo_viewer", body("v1")));
      expect(v.status).toBe(403);
      expect((await v.json()).error.code).toBe("forbidden");
      const authorized = (
        await (await h.handler(get("/payments?status=authorized&limit=1", h.key))).json()
      ).data[0];
      for (const sub of ["capture", "cancel", "authentication"]) {
        expect(
          (await h.handler(cookiePost(`/payments/${authorized.id}/${sub}`, "usr_demo_viewer", {})))
            .status,
        ).toBe(403);
      }
      h.nextPaymentId("pay_m7_analyst_1");
      const a = await h.handler(cookiePost("/payments", "usr_demo_analyst", body("a1")));
      expect([201, 202]).toContain(a.status);
      expect((await h.store.getPayment(NOVA, "pay_m7_analyst_1"))?.payment_id).toBe(
        "pay_m7_analyst_1",
      );
      expect(ids.length).toBeGreaterThan(0);
    });

    it("CSRF and session integrity: no origin, foreign origin, tampered or foreign-scope cookies", async () => {
      await populate();
      const cred = h.credentials.find((c) => c.status === "active")!;
      const body = {
        order_id: "order_csrf",
        amount_minor: 1000,
        currency: "USD",
        credential_id: cred.credential_id,
      };
      const noOrigin = await h.handler(
        post("/payments", null, body, "idem_csrf_1", {
          cookie: sessionHeader(h, "usr_demo_admin"),
        }),
      );
      expect(noOrigin.status).toBe(403);
      expect((await noOrigin.json()).error.code).toBe("forbidden_origin");
      expect(
        (
          await h.handler(
            cookiePost("/payments", "usr_demo_admin", body, { origin: "http://evil.example" }),
          )
        ).status,
      ).toBe(403);
      const tampered = sessionHeader(h, "usr_demo_viewer").replace(/.$/, (c) =>
        c === "A" ? "B" : "A",
      );
      expect(
        (
          await h.handler(
            new Request(`${BASE}/analytics/summary`, { headers: { cookie: tampered } }),
          )
        ).status,
      ).toBe(401);
      expect((await h.handler(new Request(`${BASE}/analytics/summary`))).status).toBe(401);
      // another merchant's admin sees none of NOVA's data
      const other = await (
        await h.handler(cookieGet("/analytics/summary", "usr_other_admin"))
      ).json();
      expect(other.summary.payment_requests).toBe(0);
      const any = (await (await h.handler(get("/payments?limit=1", h.key))).json()).data[0];
      expect(
        (await h.handler(cookieGet(`/payments/${any.id}/trace`, "usr_other_admin"))).status,
      ).toBe(404);
      expect(OTHER.merchant_id).not.toBe(NOVA.merchant_id);
    });

    it("runs: payments carry no run unless the service is configured with one", async () => {
      await populate();
      const list = await (await h.handler(get("/payments?limit=1", h.key))).json();
      expect(list.data[0].run_id).toBeNull();
      expect((await (await h.handler(get("/runs", h.key))).json()).data).toEqual([]);
    });
  });
}
