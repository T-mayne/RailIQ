import { afterEach, describe, expect, it } from "vitest";
import {
  BASE,
  get,
  makeHarness,
  NOVA,
  post,
  sessionHeader,
  STATIC_NO_FAILOVER,
  TEST_DATABASE_URL,
  type Harness,
  type StoreKind,
} from "../fixtures/api.ts";

/**
 * M8b security sweep (spec §22): one merchant's resources are invisible and immutable to
 * another merchant on EVERY route family — payments, attempts, traces, captures, policies,
 * experiments, exports, audit, runs, credentials, analytics — through both an API key and an
 * admin session. Adds no new behaviour; it proves the existing scoping holds everywhere at once.
 */
const KINDS: Array<{ kind: StoreKind; enabled: boolean }> = [
  { kind: "memory", enabled: true },
  { kind: "postgres", enabled: Boolean(TEST_DATABASE_URL) },
];
const ORIGIN = "http://localhost";

for (const { kind, enabled } of KINDS) {
  describe.skipIf(!enabled)(`M8b isolation sweep (${kind} store)`, () => {
    let h: Harness;
    afterEach(async () => {
      await h?.close();
    });

    it("another merchant cannot see or change any NOVA resource", async () => {
      h = await makeHarness(kind, {
        credentialCount: 20,
        experiments: true,
        policy: { ...STATIC_NO_FAILOVER, strategy: "static_failover", retry_budget: 1 },
      });
      const as = (userId: string, method: string, path: string, body?: unknown) =>
        h.handler(
          new Request(`${BASE}${path}`, {
            method,
            headers: {
              cookie: sessionHeader(h, userId),
              origin: ORIGIN,
              ...(body !== undefined ? { "content-type": "application/json" } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          }),
        );

      // NOVA resources
      const cred = h.credentials[0]!;
      const created = await h.handler(
        post(
          "/payments",
          h.key,
          {
            order_id: "order_iso_1",
            amount_minor: 4_200,
            currency: "USD",
            credential_id: cred.credential_id,
          },
          "iso_1",
        ),
      );
      expect(created.status).toBeLessThan(300);
      const payment = await created.json();
      const pid = payment.id as string;
      const draft = await as("usr_demo_analyst", "POST", "/routing/policies", {
        ...STATIC_NO_FAILOVER,
        strategy: "least_cost",
        retry_budget: 1,
      });
      expect(draft.status).toBe(201);
      const policyId = (await draft.json()).policy_id as string;
      const exp = await as("usr_demo_analyst", "POST", "/experiments", {
        scenario_id: "normal",
        size: 200,
        seeds: [1],
        arms: [{ strategy: "static_failover" }, { strategy: "least_cost" }],
      });
      const expId = (await exp.json()).experiment_id as string;
      await h.jobs!.settled(expId);
      const secrets = [pid, policyId, expId, "order_iso_1", NOVA.merchant_id, cred.credential_id];

      const otherSession = (method: string, path: string, body?: unknown) =>
        h.handler(
          new Request(`${BASE}${path}`, {
            method,
            headers: {
              cookie: sessionHeader(h, "usr_other_admin"),
              origin: ORIGIN,
              "idempotency-key": `other_${method}_${path.length}`,
              ...(body !== undefined ? { "content-type": "application/json" } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          }),
        );

      // 1. direct reads of NOVA ids → 404, through a key and through an admin session
      for (const path of [
        `/payments/${pid}`,
        `/payments/${pid}/attempts`,
        `/payments/${pid}/trace`,
        `/experiments/${expId}`,
        `/experiments/${expId}/export?format=csv`,
        `/experiments/${expId}/export?format=json`,
      ]) {
        expect((await h.handler(get(path, h.otherKey))).status, `key GET ${path}`).toBe(404);
        expect((await otherSession("GET", path)).status, `session GET ${path}`).toBe(404);
      }

      // 2. mutations on NOVA ids are refused and change nothing
      for (const [path, body] of [
        [`/payments/${pid}/capture`, { amount_minor: 100 }],
        [`/payments/${pid}/cancel`, {}],
        [`/routing/policies/${policyId}/activate`, undefined],
        [`/experiments/${expId}/cancel`, undefined],
      ] as const) {
        const r = await otherSession("POST", path, body);
        expect(r.status, `session POST ${path}`).toBeGreaterThanOrEqual(400);
        expect(r.status, `session POST ${path}`).not.toBe(500);
      }
      const after = await (await h.handler(get(`/payments/${pid}`, h.key))).json();
      expect(after.status).toBe(payment.status);
      expect(after.amount_captured_minor ?? 0).toBe(payment.amount_captured_minor ?? 0);
      const pol = await (await as("usr_demo_viewer", "GET", "/routing/policies")).json();
      const rows = pol.data as Array<{ policy_id: string; status: string }>;
      expect(rows.find((p) => p.policy_id === policyId)?.status).toBe("draft");
      expect((await h.store.getExperiment(NOVA, expId))!.status).toBe("completed");

      // 3. every list / aggregate route is free of NOVA identifiers
      for (const path of [
        "/payments",
        "/payments?format=csv",
        "/audit",
        "/runs",
        "/routing/policies",
        "/credentials",
        "/experiments",
        "/experiments?kind=lab",
        "/analytics/summary",
        "/analytics/breakdown?by=processor",
        "/me",
      ]) {
        const r = await otherSession("GET", path);
        expect(r.status, `GET ${path}`).toBe(200);
        const text = await r.text();
        for (const s of secrets) expect(text, `GET ${path} leaks ${s}`).not.toContain(s);
      }
    }, 60_000);
  });
}
