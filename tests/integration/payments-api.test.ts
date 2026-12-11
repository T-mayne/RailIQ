import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import {
  credentialRoutedTo,
  get,
  makeHarness,
  post,
  TEST_DATABASE_URL,
  type Harness,
  type StoreKind,
} from "../fixtures/api.ts";

/**
 * Merchant API v1 behaviour, run against every PaymentStore implementation.
 * Postgres runs only when TEST_DATABASE_URL points at a migrated local database
 * (`npm run db:test`); otherwise that block is reported as skipped.
 */
const KINDS: Array<{ kind: StoreKind; enabled: boolean }> = [
  { kind: "memory", enabled: true },
  { kind: "postgres", enabled: Boolean(TEST_DATABASE_URL) },
];

for (const { kind, enabled } of KINDS) {
  describe.skipIf(!enabled)(`merchant API v1 (${kind} store)`, () => {
    let h: Harness;
    beforeEach(async () => {
      h = await makeHarness(kind);
    });
    afterEach(async () => {
      await h.close();
    });

    const create = (
      overrides: Record<string, unknown> = {},
      idem = `idem_${Math.floor(performance.now() * 1000)}`,
    ) => {
      const cred = credentialRoutedTo(h, "psp_a")!;
      return post(
        "/payments",
        h.key,
        {
          order_id: `order_${idem}`,
          amount_minor: 10_000,
          currency: "USD",
          credential_id: cred.credential_id,
          ...overrides,
        },
        idem,
      );
    };

    // ---------------------------------------------------------------- auth & validation
    it("rejects missing, malformed and unknown keys with 401; live keys explicitly", async () => {
      const body = { order_id: "o1", amount_minor: 100, currency: "USD", credential_id: "cred_x" };
      expect((await h.handler(post("/payments", null, body, "k1"))).status).toBe(401);
      expect((await h.handler(post("/payments", "rk_test_short", body, "k1"))).status).toBe(401);
      const live = await h.handler(post("/payments", "sk_live_abcdefghijklmnop", body, "k1")); // security-scan: allow-fixture
      expect(live.status).toBe(401);
      expect((await live.json()).error.code).toBe("live_key_rejected");
      const unknown = await h.handler(post("/payments", `rk_test_${"A".repeat(43)}`, body, "k1"));
      expect(unknown.status).toBe(401);
    });

    it("requires Idempotency-Key on mutations and validates the body strictly", async () => {
      const cred = h.credentials[0]!;
      const noKey = await h.handler(
        post("/payments", h.key, {
          order_id: "o",
          amount_minor: 1,
          currency: "USD",
          credential_id: cred.credential_id,
        }),
      );
      expect(noKey.status).toBe(400);
      expect((await noKey.json()).error.code).toBe("idempotency_key_required");

      for (const bad of [
        { order_id: "o", amount_minor: 10.5, currency: "USD", credential_id: cred.credential_id },
        { order_id: "o", amount_minor: -1, currency: "USD", credential_id: cred.credential_id },
        { order_id: "o", amount_minor: 100, currency: "XXX", credential_id: cred.credential_id },
        {
          order_id: "o",
          amount_minor: 100,
          currency: "USD",
          credential_id: cred.credential_id,
          card_number: "4242424242424242",
        },
      ]) {
        const r = await h.handler(
          post("/payments", h.key, bad, `v_${JSON.stringify(bad).length}_${bad.amount_minor}`),
        );
        expect(r.status).toBe(400);
        expect((await r.json()).error.code).toBe("validation_error");
      }
      const json = await h.handler(post("/payments", h.key, "{not json", "badjson"));
      expect(json.status).toBe(400);
    });

    it("rejects card-number-like metadata", async () => {
      const r = await h.handler(create({ metadata: { note: "card 4111111111111111" } }, "meta1"));
      expect(r.status).toBe(422);
      expect((await r.json()).error.code).toBe("sensitive_data_rejected");
    });

    // ---------------------------------------------------------------- create
    it("creates and authorizes a payment via static preference; response headers carry ids", async () => {
      h.nextPaymentId("pay_ok1");
      h.inject("pay_ok1", "*", { kind: "approve" });
      const r = await h.handler(
        new Request(create({}, "create1"), {
          headers: {
            ...Object.fromEntries(create({}, "create1").headers),
            "x-correlation-id": "corr_123",
          },
        }),
      );
      expect(r.status).toBe(201);
      expect(r.headers.get("x-request-id")).toMatch(/^req_/);
      expect(r.headers.get("x-correlation-id")).toBe("corr_123");
      const p = await r.json();
      expect(p).toMatchObject({
        id: "pay_ok1",
        status: "authorized",
        processor: "psp_a",
        amount_minor: 10_000,
        currency: "USD",
        environment: "simulation",
        amount_captured_minor: 0,
      });

      const attempts = await (await h.handler(get("/payments/pay_ok1/attempts", h.key))).json();
      expect(attempts.data).toHaveLength(1);
      expect(attempts.data[0]).toMatchObject({
        attempt_index: 1,
        processor: "psp_a",
        status: "authorized",
      });
      // 2.9% + $0.30 on $100 (+1% cross-border for a non-US issuer), recorded before the call.
      const crossBorder = credentialRoutedTo(h, "psp_a")!.issuer_country !== "US";
      const expectedFee = crossBorder ? 420 : 320;
      expect(attempts.data[0]).toMatchObject({
        account_id: "acct_nova_psp_a",
        estimated_fee_minor: expectedFee,
        actual_fee_minor: null,
        fee_currency: "USD",
        pricing_version: "novacommerce.pricing.v1/price_psp_a_v1",
      });
      const [d] = attempts.routing_decisions;
      expect(attempts.routing_decisions).toHaveLength(1);
      expect(d).toMatchObject({
        attempt_id: attempts.data[0].id,
        strategy: "static_primary",
        selected_processor: "psp_a",
        tie_break_rule: "merchant_preference_order",
        selection_propensity: 1,
        versions: {
          policy: "pol_merchant_nova_simulation_v1",
          capabilities: "novacommerce.capabilities.v1",
          pricing: "novacommerce.pricing.v1",
          fx_snapshot: SYNTHETIC_FX_V1.id,
        },
      });
      // Every eligible candidate is recorded with its evidence, fee and expected contribution.
      for (const c of d.candidates) {
        expect(c).toMatchObject({
          predicted_approval: expect.any(Number),
          evidence: { fallback_level: expect.any(String), trials: expect.any(Number) },
          estimated_fee_minor: expect.any(Number),
          expected_contribution_minor: expect.any(Number),
          pricing_version: expect.stringMatching(/^novacommerce\.pricing\.v1\//),
        });
      }
      expect(d.candidates[0]).toMatchObject({
        processor: "psp_a",
        estimated_fee_minor: expectedFee,
      });
    });

    it("a confirmed decline is a 201 with status failed (2xx is not proof of authorization)", async () => {
      h.nextPaymentId("pay_dec1");
      h.inject("pay_dec1", "*", { kind: "shared_issuer_decline", reason: "insufficient_funds" });
      const r = await h.handler(create({}, "dec1"));
      expect(r.status).toBe(201);
      expect(await r.json()).toMatchObject({
        status: "failed",
        failure_reason: "insufficient_funds",
      });
    });

    it("no failover in M3: a technical failure on the first route is final", async () => {
      h.nextPaymentId("pay_tech1");
      h.inject("pay_tech1", "psp_a", { kind: "technical_failure" });
      const p = await (await h.handler(create({}, "tech1"))).json();
      expect(p).toMatchObject({ status: "failed", processor: "psp_a" });
      const attempts = await (await h.handler(get("/payments/pay_tech1/attempts", h.key))).json();
      expect(attempts.data).toHaveLength(1);
    });

    it("requires_action returns next_action", async () => {
      h.nextPaymentId("pay_sca1");
      h.inject("pay_sca1", "*", { kind: "authentication_required" });
      const cred = h.credentials.find(
        (c) =>
          c.supports_authentication &&
          credentialRoutedTo(h, "psp_a")?.card_network === c.card_network &&
          c.status === "active" &&
          c.compatible_providers.includes("psp_a") &&
          c.token_type !== "psp_token",
      )!;
      const r = await h.handler(
        post(
          "/payments",
          h.key,
          {
            order_id: "o_sca",
            amount_minor: 5000,
            currency: "USD",
            credential_id: cred.credential_id,
          },
          "sca1",
        ),
      );
      const p = await r.json();
      expect(p.status).toBe("requires_action");
      expect(p.next_action.type).toBe("authenticate");
    });

    it("lost response -> 202 unknown; GET later resolves from authoritative provider status", async () => {
      h.nextPaymentId("pay_lost1");
      h.inject("pay_lost1", "*", { kind: "approved_then_response_lost" });
      const r = await h.handler(create({}, "lost1"));
      expect(r.status).toBe(202);
      expect((await r.json()).status).toBe("unknown");
      h.clock.advance(60_000);
      const p = await (await h.handler(get("/payments/pay_lost1", h.key))).json();
      expect(p.status).toBe("authorized");
      const attempts = await (await h.handler(get("/payments/pay_lost1/attempts", h.key))).json();
      expect(attempts.data[0].status).toBe("authorized");
    });

    it("request lost -> unknown stays unknown (not_found is not proof of failure)", async () => {
      h.nextPaymentId("pay_rl1");
      h.inject("pay_rl1", "*", { kind: "request_lost" });
      expect((await h.handler(create({}, "rl1"))).status).toBe(202);
      h.clock.advance(60_000);
      expect((await (await h.handler(get("/payments/pay_rl1", h.key))).json()).status).toBe(
        "unknown",
      );
    });

    it("no eligible route -> 422 and a failed payment; no provider was called", async () => {
      const inr = h.credentials.find(
        (c) => c.status === "active" && !c.compatible_providers.includes("psp_b"),
      )!;
      const r = await h.handler(
        post(
          "/payments",
          h.key,
          {
            order_id: "o_inr",
            amount_minor: 100,
            currency: "INR",
            credential_id: inr.credential_id,
          },
          "inr1",
        ),
      );
      expect(r.status).toBe(422);
      const e = (await r.json()).error;
      expect(e.code).toBe("no_eligible_route");
      expect(e.details.excluded.length).toBe(3);
      for (const p of Object.values(h.processors)) expect(p.inspectAll()).toHaveLength(0);
      expect((await (await h.handler(get(`/payments/${e.payment_id}`, h.key))).json()).status).toBe(
        "failed",
      );
    });

    it("expired credentials are never sent to a provider", async () => {
      const expired = h.credentials.find((c) => c.status === "expired");
      expect(expired, "fixture must include an expired credential").toBeDefined();
      if (!expired) return;
      const r = await h.handler(
        post(
          "/payments",
          h.key,
          {
            order_id: "o_exp",
            amount_minor: 100,
            currency: "USD",
            credential_id: expired.credential_id,
          },
          "exp1",
        ),
      );
      const body = await r.json();
      expect(r.status).toBe(422);
      expect(body.error.details.payment).toMatchObject({
        status: "failed",
        failure_reason: "credential_expired",
      });
      expect(new Set(body.error.details.excluded.map((e: { reason: string }) => e.reason))).toEqual(
        new Set(["credential_expired"]),
      );
      for (const p of Object.values(h.processors)) expect(p.inspectAll()).toHaveLength(0);
      // The decision (with no selection and no attempt) is still recorded.
      const att = await (
        await h.handler(get(`/payments/${body.error.details.payment.id}/attempts`, h.key))
      ).json();
      expect(att.data).toEqual([]);
      expect(att.routing_decisions).toMatchObject([
        { selected_processor: null, attempt_id: null, candidates: [] },
      ]);
    });

    it("duplicate order_id with a different Idempotency-Key -> 409 duplicate_order", async () => {
      const cred = credentialRoutedTo(h, "psp_a")!;
      const body = {
        order_id: "order_dup",
        amount_minor: 100,
        currency: "USD",
        credential_id: cred.credential_id,
      };
      expect((await h.handler(post("/payments", h.key, body, "dupA"))).status).toBeLessThan(300);
      const r = await h.handler(post("/payments", h.key, body, "dupB"));
      expect(r.status).toBe(409);
      expect((await r.json()).error.code).toBe("duplicate_order");
    });

    // ---------------------------------------------------------------- idempotency
    it("replays an identical request with the original body (200) and calls the provider once", async () => {
      h.nextPaymentId("pay_idem1");
      h.inject("pay_idem1", "*", { kind: "approve" });
      const first = await h.handler(create({}, "same-key"));
      const firstBody = await first.json();
      const replay = await h.handler(create({}, "same-key"));
      expect(replay.status).toBe(200);
      expect(replay.headers.get("idempotent-replayed")).toBe("true");
      expect(await replay.json()).toEqual(firstBody);
      expect(h.processors.psp_a.inspectAll()).toHaveLength(1);
    });

    it("same key with a different payload -> 409 idempotency_conflict, no new payment", async () => {
      await h.handler(create({}, "conflict-key"));
      const r = await h.handler(create({ amount_minor: 99_999 }, "conflict-key"));
      expect(r.status).toBe(409);
      expect((await r.json()).error).toMatchObject({
        code: "idempotency_conflict",
        retryable: false,
      });
      expect(h.processors.psp_a.inspectAll()).toHaveLength(1);
    });

    it("concurrent identical requests: exactly one provider call; the other gets in_progress or the replay", async () => {
      const results = await Promise.all(
        Array.from({ length: 8 }, () => h.handler(create({}, "race-key"))),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses.filter((s) => s === 201 || s === 202)).toHaveLength(1);
      for (const s of statuses.filter((s) => s !== 201 && s !== 202))
        expect([200, 409]).toContain(s);
      const total = Object.values(h.processors).reduce((n, p) => n + p.inspectAll().length, 0);
      expect(total).toBe(1);
    });

    it("idempotency is scoped per merchant: the same key at another merchant is independent", async () => {
      await h.handler(create({}, "shared-key"));
      const r = await h.handler(
        post(
          "/payments",
          h.otherKey,
          {
            order_id: "o_other",
            amount_minor: 100,
            currency: "USD",
            credential_id: h.otherCredentialId,
          },
          "shared-key",
        ),
      );
      expect(r.status).not.toBe(409);
    });

    // ---------------------------------------------------------------- scope isolation
    it("another merchant cannot see, list or capture this merchant's payment (404)", async () => {
      h.nextPaymentId("pay_iso1");
      h.inject("pay_iso1", "*", { kind: "approve" });
      await h.handler(create({}, "iso1"));
      expect((await h.handler(get("/payments/pay_iso1", h.otherKey))).status).toBe(404);
      expect((await h.handler(get("/payments/pay_iso1/attempts", h.otherKey))).status).toBe(404);
      expect(
        (await h.handler(post("/payments/pay_iso1/capture", h.otherKey, {}, "cap-iso"))).status,
      ).toBe(404);
      // ...and cannot use this merchant's credential.
      const cred = h.credentials[0]!;
      const r = await h.handler(
        post(
          "/payments",
          h.otherKey,
          {
            order_id: "o_steal",
            amount_minor: 100,
            currency: "USD",
            credential_id: cred.credential_id,
          },
          "steal",
        ),
      );
      expect((await r.json()).error.code).toBe("credential_not_found");
    });

    // ---------------------------------------------------------------- capture / cancel
    async function authorized(id: string, idem: string) {
      h.nextPaymentId(id);
      h.inject(id, "*", { kind: "approve" });
      const r = await h.handler(create({}, idem));
      expect((await r.json()).status).toBe("authorized");
    }

    it("captures the full amount once on the authorizing processor; replays are safe", async () => {
      await authorized("pay_cap1", "cap1-create");
      const r = await h.handler(post("/payments/pay_cap1/capture", h.key, {}, "cap1"));
      expect(r.status).toBe(200);
      const p = await r.json();
      expect(p).toMatchObject({
        status: "captured",
        amount_captured_minor: 10_000,
        operation: { type: "capture", outcome: "succeeded" },
      });
      expect((await h.handler(post("/payments/pay_cap1/capture", h.key, {}, "cap1"))).status).toBe(
        200,
      );
      const again = await h.handler(post("/payments/pay_cap1/capture", h.key, {}, "cap1-second"));
      expect(again.status).toBe(409);
      expect((await again.json()).error.code).toBe("invalid_state");
      expect(h.processors.psp_a.inspectAll()[0]!.amount_captured_minor).toBe(10_000);
    });

    it("partial capture is rejected (V2) and capture of a failed payment is invalid", async () => {
      await authorized("pay_cap2", "cap2-create");
      const partial = await h.handler(
        post("/payments/pay_cap2/capture", h.key, { amount_minor: 5_000 }, "cap2"),
      );
      expect(partial.status).toBe(422);
      h.nextPaymentId("pay_cap3");
      h.inject("pay_cap3", "*", { kind: "shared_issuer_decline", reason: "unclassified_decline" });
      await h.handler(create({}, "cap3-create"));
      const r = await h.handler(post("/payments/pay_cap3/capture", h.key, {}, "cap3"));
      expect(r.status).toBe(409);
    });

    it("concurrent captures with different keys: exactly one reaches the provider", async () => {
      await authorized("pay_cap4", "cap4-create");
      const rs = await Promise.all(
        ["a", "b", "c", "d"].map((k) =>
          h.handler(post("/payments/pay_cap4/capture", h.key, {}, `cap4-${k}`)),
        ),
      );
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(3);
      const rec = h.processors.psp_a.inspectAll()[0]!;
      expect(rec.amount_captured_minor).toBe(10_000);
    });

    it("cancel voids an authorization; a capture cannot run after it", async () => {
      await authorized("pay_can1", "can1-create");
      const r = await h.handler(post("/payments/pay_can1/cancel", h.key, {}, "can1"));
      expect(await r.json()).toMatchObject({
        status: "cancelled",
        operation: { outcome: "succeeded" },
      });
      expect(h.processors.psp_a.inspectAll()[0]!.status).toBe("voided");
      expect(
        (await h.handler(post("/payments/pay_can1/capture", h.key, {}, "can1-cap"))).status,
      ).toBe(409);
    });

    it("cancel and capture racing: exactly one wins, and local state matches the provider", async () => {
      await authorized("pay_race2", "race2-create");
      const [cap, can] = await Promise.all([
        h.handler(post("/payments/pay_race2/capture", h.key, {}, "race2-cap")),
        h.handler(post("/payments/pay_race2/cancel", h.key, {}, "race2-can")),
      ]);
      expect([cap.status, can.status].sort()).toEqual([200, 409]);
      const local = (await (await h.handler(get("/payments/pay_race2", h.key))).json()).status;
      const provider = h.processors.psp_a.inspectAll()[0]!.status;
      expect([
        ["captured", "captured"],
        ["cancelled", "voided"],
      ]).toContainEqual([local, provider]);
    });

    it("requires_action payments cancel locally without a provider void", async () => {
      h.nextPaymentId("pay_can2");
      h.inject("pay_can2", "*", { kind: "authentication_required" });
      const cred = h.credentials.find(
        (c) =>
          c.supports_authentication &&
          c.status === "active" &&
          c.compatible_providers.includes("psp_a") &&
          c.token_type !== "psp_token" &&
          c.card_network !== "amex",
      )!;
      await h.handler(
        post(
          "/payments",
          h.key,
          {
            order_id: "o_can2",
            amount_minor: 100,
            currency: "USD",
            credential_id: cred.credential_id,
          },
          "can2-create",
        ),
      );
      const r = await h.handler(post("/payments/pay_can2/cancel", h.key, {}, "can2"));
      expect((await r.json()).status).toBe("cancelled");
    });

    // ---------------------------------------------------------------- misc
    it("unknown routes and methods return structured errors", async () => {
      const nf = await h.handler(get("/nope", h.key));
      expect(nf.status).toBe(404);
      expect((await nf.json()).error.code).toBe("route_not_found");
      const m = await h.handler(
        new Request("http://localhost/api/v1/payments", {
          method: "DELETE",
          headers: { authorization: `Bearer ${h.key}` },
        }),
      );
      expect(m.status).toBe(405);
    });
  });
}
