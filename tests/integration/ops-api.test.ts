import { afterEach, describe, expect, it } from "vitest";
import {
  BASE,
  credentialRoutedTo,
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
import type { PolicyDraft } from "../../lib/policies/policy.ts";

/**
 * M7b "operate" API on every PaymentStore implementation: simulation controls change real
 * routing (visible in stored decisions), policy lifecycle is role-gated and audited, the route
 * preview has no side effects, simulator scenarios are bound to exactly one payment.
 */
const KINDS: Array<{ kind: StoreKind; enabled: boolean }> = [
  { kind: "memory", enabled: true },
  { kind: "postgres", enabled: Boolean(TEST_DATABASE_URL) },
];
const FAILOVER: PolicyDraft = {
  ...STATIC_NO_FAILOVER,
  strategy: "static_failover",
  retry_budget: 1,
};
const ORIGIN = "http://localhost";

for (const { kind, enabled } of KINDS) {
  describe.skipIf(!enabled)(`M7b ops API (${kind} store)`, () => {
    let h: Harness;
    afterEach(async () => {
      await h?.close();
    });
    let seq = 0;
    const pid = () => `pay_m7b${kind[0]}${(++seq).toString().padStart(4, "0")}`;

    const as = (userId: string, method: string, path: string, body?: unknown) =>
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          cookie: sessionHeader(h, userId),
          origin: ORIGIN,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    const json = async (r: Response | Promise<Response>) => {
      const res = await r;
      return { status: res.status, body: await res.json() };
    };
    const createVia = (userId: string, id: string, credential_id: string, metadata?: object) => {
      h.nextPaymentId(id);
      return h.handler(
        post(
          "/payments",
          null,
          {
            order_id: `order_${id}`,
            amount_minor: 10_000,
            currency: "USD",
            credential_id,
            ...(metadata ? { metadata } : {}),
          },
          `idem_${id}`,
          { cookie: sessionHeader(h, userId), origin: ORIGIN },
        ),
      );
    };

    it("processors: capabilities, pricing, health and simulation state for any reader", async () => {
      h = await makeHarness(kind, { policy: FAILOVER, health: true });
      const r = await json(h.handler(as("usr_demo_viewer", "GET", "/processors")));
      expect(r.status).toBe(200);
      expect(r.body.processors.map((p: { processor_id: string }) => p.processor_id)).toEqual([
        "psp_a",
        "psp_b",
        "psp_c",
      ]);
      expect(r.body.processors[0].pricing.success_pct_bps).toBe(290);
      expect(r.body.processors[0].account.account_id).toBe("acct_nova_psp_a");
      expect(r.body.simulation.presets).toEqual(["outage", "degraded", "slow"]);
      expect(r.body.simulation.unavailable.fee_change).toMatch(/experiment-only pricing option/);
      expect(JSON.stringify(r.body)).not.toMatch(/multiplier/); // hidden parameters never leak
    });

    it("conditions: only admin may change them; an outage changes real routing; audited", async () => {
      h = await makeHarness(kind, { policy: FAILOVER, health: true, runId: "run_ops_live" });
      const body = { provider: "psp_a", preset: "outage", duration_s: 600 };
      for (const u of ["usr_demo_viewer", "usr_demo_analyst"]) {
        const r = await json(h.handler(as(u, "POST", "/simulation/conditions", body)));
        expect(r.status).toBe(403);
      }
      expect((await h.handler(post("/simulation/conditions", h.key, body))).status).toBe(403);
      const started = await json(
        h.handler(as("usr_demo_admin", "POST", "/simulation/conditions", body)),
      );
      expect(started.status).toBe(201);
      expect(started.body.active).toHaveLength(1);

      // Real traffic: A-first credentials fail on A and fail over, until A's breaker opens and
      // routing excludes A before any call (health_blocked in the stored decision).
      const cred = credentialRoutedTo(h, "psp_a")!;
      const ids: string[] = [];
      for (let i = 0; i < 45; i++) {
        const id = pid();
        ids.push(id);
        await createVia("usr_demo_analyst", id, cred.credential_id);
        h.clock.advance(200);
      }
      const last = await h.store.listRoutingDecisions(NOVA, ids.at(-1)!);
      const excluded = last[0]!.excluded as Array<{ processor_id: string; reason: string }>;
      expect(excluded).toContainEqual(
        expect.objectContaining({ processor_id: "psp_a", reason: "health_blocked" }),
      );
      expect(last[0]!.selected_processor).not.toBe("psp_a");
      const first = await h.store.listAttempts(NOVA, ids[0]!);
      expect(first[0]!.processor_id).toBe("psp_a");
      expect(first[0]!.status).toBe("confirmed_failure");

      const cleared = await json(
        h.handler(as("usr_demo_admin", "DELETE", "/simulation/conditions")),
      );
      expect(cleared.body).toMatchObject({ cleared: 1, active: [] });
      const audit = await json(h.handler(as("usr_demo_viewer", "GET", "/audit")));
      expect(audit.body.data.map((a: { action: string }) => a.action)).toEqual([
        "simulation.condition.clear",
        "simulation.condition.start",
      ]);
      expect(audit.body.data[1]).toMatchObject({ actor: "usr_demo_admin", entity: "psp_a:outage" });
      // incident log: only transitions produced by THIS service's run (not another clock's)
      await h.store.insertBreakerEvents([
        {
          event_id: "brk_other_run",
          processor_id: "psp_b",
          account_id: "acct_nova_psp_b",
          region: "EU",
          scope: "acct_nova_psp_b|EU",
          config_version: "breaker.v1",
          from: "closed",
          to: "open",
          reason: "error_threshold",
          window: {},
          cooldown_ms: 30_000,
          occurred_at: "2026-11-12T10:00:00.000Z",
          run_id: null,
        },
      ]);
      const procs = await json(h.handler(as("usr_demo_viewer", "GET", "/processors")));
      expect(procs.body.breaker_events.length).toBeGreaterThan(0);
      const shown = procs.body.breaker_events as Array<{ event_id: string; run_id: string }>;
      expect(shown.map((e) => e.event_id)).not.toContain("brk_other_run");
      expect(shown.every((e) => e.run_id === "run_ops_live")).toBe(true);
      expect((await h.store.listBreakerEvents(100)).map((e) => e.event_id)).toContain(
        "brk_other_run",
      );
      // another merchant's workspace sees none of it
      const other = await json(h.handler(as("usr_other_admin", "GET", "/audit")));
      expect(other.body.data).toEqual([]);
    });

    it("policies: analyst drafts, only admin activates/rolls back; new payments pin the new version", async () => {
      h = await makeHarness(kind, { policy: FAILOVER });
      const list0 = await json(h.handler(as("usr_demo_viewer", "GET", "/routing/policies")));
      const v1 = list0.body.effective.policy_id as string;
      expect(list0.body.locked_rules.length).toBeGreaterThanOrEqual(3);

      const draft = { ...FAILOVER, strategy: "least_cost", notes: "cheapest first" };
      expect(
        (await h.handler(as("usr_demo_viewer", "POST", "/routing/policies", draft))).status,
      ).toBe(403);
      const bad = await json(
        h.handler(
          as("usr_demo_analyst", "POST", "/routing/policies", {
            ...draft,
            strategy: "static_primary",
          }),
        ),
      );
      expect(bad.status).toBe(400);
      expect(bad.body.error.details.problems.join(" ")).toMatch(/retry_budget must be 0/);
      const created = await json(
        h.handler(as("usr_demo_analyst", "POST", "/routing/policies", draft)),
      );
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        status: "draft",
        version: 2,
        created_by: "usr_demo_analyst",
      });
      const v2 = created.body.policy_id as string;

      expect(
        (await h.handler(as("usr_demo_analyst", "POST", `/routing/policies/${v2}/activate`)))
          .status,
      ).toBe(403);
      expect((await h.handler(post(`/routing/policies/${v2}/activate`, h.key, {}))).status).toBe(
        403,
      );
      const act = await json(
        h.handler(as("usr_demo_admin", "POST", `/routing/policies/${v2}/activate`)),
      );
      expect(act).toMatchObject({ status: 200, body: { activated: v2, archived: v1 } });
      const again = await json(
        h.handler(as("usr_demo_admin", "POST", `/routing/policies/${v2}/activate`)),
      );
      expect(again.status).toBe(409);
      expect(
        (await h.handler(as("usr_demo_admin", "POST", "/routing/policies/pol_nope/activate")))
          .status,
      ).toBe(404);

      const id = pid();
      await createVia(
        "usr_demo_analyst",
        id,
        h.credentials.find((c) => c.status === "active")!.credential_id,
      );
      expect((await h.store.getPayment(NOVA, id))!.policy_version).toBe(v2);

      const rb = await json(
        h.handler(as("usr_demo_admin", "POST", `/routing/policies/${v1}/rollback`)),
      );
      expect(rb.status).toBe(200);
      expect(rb.body).toMatchObject({ copy_of: v1, archived: v2 });
      const after = await json(h.handler(as("usr_demo_viewer", "GET", "/routing/policies")));
      expect(after.body.effective).toMatchObject({
        policy_id: rb.body.activated,
        strategy: "static_failover",
        based_on: v1,
      });
      expect(after.body.data.map((p: { status: string }) => p.status)).toEqual([
        "active",
        "archived",
        "archived",
      ]);

      const audit = await json(h.handler(as("usr_demo_viewer", "GET", "/audit")));
      const actions = audit.body.data.map(
        (a: { action: string; actor: string }) => `${a.action}:${a.actor}`,
      );
      expect(actions).toEqual(
        expect.arrayContaining([
          "routing_policy.draft:usr_demo_analyst",
          "routing_policy.activate:usr_demo_admin",
          "routing_policy.rollback:usr_demo_admin",
        ]),
      );
      expect(actions.filter((a: string) => a.startsWith("routing_policy.activate"))).toHaveLength(
        2,
      );
    });

    it("preview scores a hypothetical payment with the real engine and changes nothing", async () => {
      h = await makeHarness(kind, { policy: FAILOVER, health: true });
      const cred = credentialWithRoutes(h, ["psp_a", "psp_b"])!;
      const before = await h.store.listPaymentFacts(NOVA, {});
      const r = await json(
        h.handler(
          as("usr_demo_viewer", "POST", "/routing/preview", {
            draft: { ...FAILOVER, allowed_processors: ["psp_b"] },
            credential_id: cred.credential_id,
            amount_minor: 10_000,
            currency: "USD",
          }),
        ),
      );
      expect(r.status).toBe(200);
      expect(r.body.policy_id).toBe("preview_draft");
      expect(r.body.selection.selected).toBe("psp_b");
      expect(r.body.evaluation.excluded).toContainEqual(
        expect.objectContaining({ processor_id: "psp_a", reason: "not_allowed_by_policy" }),
      );
      expect(r.body.evaluation.versions.pricing_book).toBe("novacommerce.pricing.v1");
      expect(r.body.credential).not.toHaveProperty("pan");
      const active = await json(
        h.handler(
          as("usr_demo_viewer", "POST", "/routing/preview", {
            credential_id: cred.credential_id,
            amount_minor: 10_000,
            currency: "USD",
          }),
        ),
      );
      expect(active.body.selection.selected).toBe("psp_a");
      expect(await h.store.listPaymentFacts(NOVA, {})).toEqual(before);
      expect(await h.store.listAudit(NOVA, 10)).toEqual([]);
      const invalid = await json(
        h.handler(
          as("usr_demo_viewer", "POST", "/routing/preview", {
            draft: { ...FAILOVER, allowed_processors: [] },
            credential_id: cred.credential_id,
            amount_minor: 10_000,
            currency: "USD",
          }),
        ),
      );
      expect(invalid.status).toBe(400);
    });

    it("simulator scenarios bind to one payment's first authorization only", async () => {
      h = await makeHarness(kind, { policy: FAILOVER });
      const ab = credentialWithRoutes(h, ["psp_a", "psp_b"])!;

      const declined = pid();
      const d = await json(
        createVia("usr_demo_analyst", declined, ab.credential_id, {
          simulation_scenario: "insufficient_funds",
        }),
      );
      expect(d.body).toMatchObject({ status: "failed", failure_reason: "insufficient_funds" });
      expect(await h.store.listAttempts(NOVA, declined)).toHaveLength(1); // no retry on a decline

      const recovered = pid();
      // Pin the retry's outcome: this test is about where the scenario applies, not B's luck.
      h.inject(recovered, "psp_b", { kind: "approve" });
      const r = await json(
        createVia("usr_demo_analyst", recovered, ab.credential_id, {
          simulation_scenario: "technical_failure",
        }),
      );
      expect(r.body.status).toBe("authorized");
      const atts = await h.store.listAttempts(NOVA, recovered);
      expect(atts.map((a) => [a.processor_id, a.status])).toEqual([
        ["psp_a", "confirmed_failure"],
        ["psp_b", "authorized"],
      ]);
      const events = await h.store.listPaymentEvents(NOVA, recovered);
      expect(events[0]!.detail).toMatchObject({ simulation_scenario: "technical_failure" });

      // a payment with no scenario right after is unaffected
      const plain = pid();
      h.inject(plain, "psp_a", { kind: "approve" });
      await createVia("usr_demo_analyst", plain, ab.credential_id);
      // Nothing leaked from the previous scenarios: only the test's own injection is present.
      // (A forced approval fixes the issuer decision only; seeded network loss still applies.)
      expect(h.scenario.injections![plain]).toEqual({ psp_a: { kind: "approve" } });
      expect(await h.store.listAttempts(NOVA, plain)).toHaveLength(1);
      expect((await h.store.listPaymentEvents(NOVA, plain))[0]!.detail).not.toHaveProperty(
        "simulation_scenario",
      );

      const lost = pid();
      const u = await json(
        createVia("usr_demo_analyst", lost, ab.credential_id, {
          simulation_scenario: "timeout_after_approval",
        }),
      );
      expect(u.body.status).toBe("unknown");
      expect(await h.store.listAttempts(NOVA, lost)).toHaveLength(1); // never rerouted

      const bogus = pid();
      const b = await json(
        createVia("usr_demo_analyst", bogus, ab.credential_id, {
          simulation_scenario: "make_money",
        }),
      );
      expect(b.status).toBe(400);
      expect(await h.store.getPayment(NOVA, bogus)).toBeNull();
      expect(
        (
          await createVia("usr_demo_viewer", pid(), ab.credential_id, {
            simulation_scenario: "technical_failure",
          })
        ).status,
      ).toBe(403);
    });

    it("ops routes are scoped: another merchant's admin cannot touch this workspace's policies", async () => {
      h = await makeHarness(kind, { policy: FAILOVER });
      const list = await json(h.handler(as("usr_demo_viewer", "GET", "/routing/policies")));
      const v1 = list.body.effective.policy_id as string;
      const r = await h.handler(as("usr_other_admin", "POST", `/routing/policies/${v1}/rollback`));
      expect(r.status).toBe(404);
      expect(OTHER.merchant_id).not.toBe(NOVA.merchant_id);
      expect((await h.handler(get("/audit", h.otherKey))).status).toBe(200);
    });
  });
}
