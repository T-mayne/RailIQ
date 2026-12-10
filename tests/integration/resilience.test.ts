import { afterEach, describe, expect, it } from "vitest";
import {
  credentialWithRoutes,
  get,
  makeHarness,
  post,
  STATIC_NO_FAILOVER,
  TEST_DATABASE_URL,
  type Harness,
  type StoreKind,
} from "../fixtures/api.ts";
import { NOVA } from "../fixtures/api.ts";
import type { PolicyDraft } from "../../lib/policies/policy.ts";

/**
 * M5: single retry/failover, authentication resume, crash recovery, unresolved queue and
 * duplicate accounting — on every PaymentStore implementation.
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

for (const { kind, enabled } of KINDS) {
  describe.skipIf(!enabled)(`M5 resilience (${kind} store)`, () => {
    let h: Harness;
    afterEach(async () => {
      await h?.close();
    });

    let seq = 0;
    async function start(policy = FAILOVER) {
      h = await makeHarness(kind, { policy });
    }
    function createReq(pay: string, idem = `idem_${pay}`, queueId = true) {
      const cred = credentialWithRoutes(h, ["psp_a", "psp_b"])!;
      expect(cred, "fixture needs an A-then-B credential").toBeDefined();
      if (queueId) h.nextPaymentId(pay);
      return post(
        "/payments",
        h.key,
        {
          order_id: `order_${pay}`,
          amount_minor: 10_000,
          currency: "USD",
          credential_id: cred.credential_id,
        },
        idem,
      );
    }
    const pid = () => `pay_m5${kind[0]}${(++seq).toString().padStart(4, "0")}`;
    const authCount = () =>
      Object.values(h.processors)
        .flatMap((p) => p.inspectAll())
        .filter((r) => ["authorized", "captured", "voided", "refunded"].includes(r.status));

    it("technical failure on A then approval on B: 1 payment, 2 attempts, 1 authorization", async () => {
      await start();
      const pay = pid();
      h.inject(pay, "psp_a", { kind: "technical_failure" });
      h.inject(pay, "psp_b", { kind: "approve" });
      const res = await h.handler(createReq(pay));
      expect(res.status).toBe(201);
      expect((await res.json()).status).toBe("authorized");
      const list = await (await h.handler(get(`/payments/${pay}/attempts`, h.key))).json();
      expect(
        list.data.map((a: { processor: string; status: string; attempt_context: string }) => [
          a.processor,
          a.status,
          a.attempt_context,
        ]),
      ).toEqual([
        ["psp_a", "confirmed_failure", "first_attempt"],
        ["psp_b", "authorized", "retry"],
      ]);
      expect(list.routing_decisions).toHaveLength(2);
      expect(list.routing_decisions[1]).toMatchObject({
        attempt_context: "retry",
        retry: { failed_processor: "psp_a", why: expect.any(String) },
      });
      expect(
        list.routing_decisions[1].candidates.map((c: { processor: string }) => c.processor),
      ).not.toContain("psp_a");
      expect(authCount()).toHaveLength(1);
      const events = await h.store.listPaymentEvents(NOVA, pay);
      expect(events.map((e: { type: string }) => e.type)).toContain("retry_route_selected");
    });

    it("issuer decline is not retried; retry budget 0 never fails over", async () => {
      await start();
      const p1 = pid();
      h.inject(p1, "psp_a", {
        kind: "shared_issuer_decline",
        reason: "insufficient_funds",
      } as never);
      await h.handler(createReq(p1));
      expect(await h.store.listAttempts(NOVA, p1)).toHaveLength(1);
      await h.close();
      await start(STATIC_NO_FAILOVER);
      const p2 = pid();
      h.inject(p2, "psp_a", { kind: "technical_failure" });
      const r = await (await h.handler(createReq(p2))).json();
      expect(r.status).toBe("failed");
      expect(await h.store.listAttempts(NOVA, p2)).toHaveLength(1);
    });

    it("lost response after A authorized: never calls B, queues verification, resolves to authorized", async () => {
      await start();
      const pay = pid();
      h.inject(pay, "psp_a", { kind: "approved_then_response_lost" });
      h.inject(pay, "psp_b", { kind: "approve" });
      const res = await h.handler(createReq(pay));
      expect(res.status).toBe(202);
      expect((await res.json()).status).toBe("unknown");
      expect(await h.store.listAttempts(NOVA, pay)).toHaveLength(1);
      expect(h.processors.psp_b.inspectAll()).toHaveLength(0);
      expect((await h.store.countGuardEvents(NOVA)).failover_blocked_unknown).toBe(1);
      expect((await h.store.listUnresolved(NOVA)).map((u) => u.status)).toEqual(["open"]);
      h.clock.advance(31_000);
      const s = await h.recover();
      expect(s).toMatchObject({ unresolved_checked: 1, resolved: 1 });
      expect((await h.store.getPayment(NOVA, pay))!.status).toBe("authorized");
      expect((await h.store.listUnresolved(NOVA))[0]!.status).toBe("resolved");
      expect(authCount()).toHaveLength(1);
    });

    it("unknown that never resolves: bounded backoff, then exhausted for manual review (never guessed)", async () => {
      await start();
      const pay = pid();
      h.inject(pay, "psp_a", { kind: "request_lost" });
      expect((await h.handler(createReq(pay))).status).toBe(202);
      const checks: string[] = [];
      for (let i = 0; i < 10; i++) {
        h.clock.advance(20 * 60_000);
        const s = await h.recover();
        if (s.unresolved_checked) checks.push(s.exhausted ? "exhausted" : "rescheduled");
      }
      expect(checks).toEqual([
        "rescheduled",
        "rescheduled",
        "rescheduled",
        "rescheduled",
        "rescheduled",
        "exhausted",
      ]);
      const [item] = await h.store.listUnresolved(NOVA);
      expect(item).toMatchObject({
        status: "exhausted",
        checks: 6,
        resolution: "manual_review_required",
      });
      expect((await h.store.getPayment(NOVA, pay))!.status).toBe("unknown");
      expect(h.processors.psp_b.inspectAll()).toHaveLength(0);
    });

    it("authentication: requires_action → resume on the same provider and attempt; replay; no retry after failure", async () => {
      await start();
      const ok = pid();
      h.inject(ok, "psp_a", { kind: "authentication_required" });
      const first = await (await h.handler(createReq(ok))).json();
      expect(first).toMatchObject({
        status: "requires_action",
        next_action: { type: "authenticate", authentication_id: expect.any(String) },
      });
      const r1 = await h.handler(
        post(
          `/payments/${ok}/authentication`,
          h.key,
          { simulated_result: "succeeded" },
          `auth_${ok}`,
        ),
      );
      expect(r1.status).toBe(200);
      const b1 = await r1.json();
      expect(["authorized", "failed"]).toContain(b1.status);
      const replay = await h.handler(
        post(
          `/payments/${ok}/authentication`,
          h.key,
          { simulated_result: "succeeded" },
          `auth_${ok}`,
        ),
      );
      expect(replay.status).toBe(200);
      expect(replay.headers.get("idempotent-replayed")).toBe("true");
      const atts = await h.store.listAttempts(NOVA, ok);
      expect(atts).toHaveLength(1);
      expect(atts[0]!.processor_id).toBe("psp_a");

      const bad = pid();
      h.inject(bad, "psp_a", { kind: "authentication_required" });
      h.inject(bad, "psp_b", { kind: "approve" });
      await h.handler(createReq(bad));
      const r2 = await (
        await h.handler(
          post(
            `/payments/${bad}/authentication`,
            h.key,
            { simulated_result: "failed" },
            `auth_${bad}`,
          ),
        )
      ).json();
      expect(r2).toMatchObject({
        status: "failed",
        failure_reason: expect.stringContaining("authentication"),
      });
      expect(await h.store.listAttempts(NOVA, bad)).toHaveLength(1);
      // Wrong state:
      const again = await h.handler(
        post(`/payments/${bad}/authentication`, h.key, {}, `auth2_${bad}`),
      );
      expect(again.status).toBe(409);
    });

    for (const point of ["after_intent", "after_send", "after_persist"] as const) {
      it(`crash ${point}: lease expires, recovery finishes exactly once, replay returns the result`, async () => {
        await start();
        const pay = pid();
        h.inject(pay, "psp_a", { kind: "approve" });
        h.crashAt(point);
        await expect(h.handler(createReq(pay))).rejects.toThrow(/simulated crash/);
        // Same key while the lease is live: in progress, not re-executed.
        const busy = await h.handler(createReq(pay));
        expect(busy.status).toBe(409);
        expect((await busy.json()).error.code).toBe("idempotency_in_progress");
        expect((await h.recover()).expired_operations).toBe(0); // lease not yet expired
        h.clock.advance(31_000);
        expect(await h.recover()).toMatchObject({ expired_operations: 1, recovered: 1 });
        expect((await h.store.getPayment(NOVA, pay))!.status).toBe("authorized");
        const replay = await h.handler(createReq(pay));
        expect(replay.status).toBe(200);
        expect((await replay.json()).status).toBe("authorized");
        expect(await h.store.listAttempts(NOVA, pay)).toHaveLength(1);
        expect(authCount()).toHaveLength(1); // provider idempotency: one authorization
        expect((await h.recover()).expired_operations).toBe(0);
      });
    }

    it("M7: recovery is run-scoped — another run's clock never takes over this run's lease", async () => {
      h = await makeHarness(kind, { policy: FAILOVER, runId: "run_virtual_test" });
      const pay = pid();
      h.inject(pay, "psp_a", { kind: "approve" });
      h.crashAt("after_send");
      await expect(h.handler(createReq(pay))).rejects.toThrow(/simulated crash/);
      // Far in the future by a wall clock: an untagged (live) service must not see it.
      const farFuture = "2099-01-01T00:00:00.000Z";
      expect(await h.store.listExpiredOperations(farFuture, 100, null)).toEqual([]);
      expect(await h.store.listExpiredOperations(farFuture, 100, "run_other")).toEqual([]);
      const mine = await h.store.listExpiredOperations(farFuture, 100, "run_virtual_test");
      expect(mine.map((o) => o.payment_id)).toEqual([pay]);
      expect(mine[0]!.run_id).toBe("run_virtual_test");
      h.clock.advance(31_000);
      expect(await h.recover()).toMatchObject({ expired_operations: 1, recovered: 1 });
      expect((await h.store.getPayment(NOVA, pay))!.run_id).toBe("run_virtual_test");
    });

    it("crash before the payment exists releases the key", async () => {
      await start();
      const op = await h.store.claimOperation({
        ...NOVA,
        operation_id: "op_orphan",
        operation_type: "payment.create",
        idempotency_key: "k_orphan",
        request_hash: "0".repeat(64),
        status: "in_progress",
        payment_id: null,
        response_status: null,
        response_body: null,
        lease_owner: "dead",
        lease_expires_at: "2026-11-01T00:00:01.000Z",
        created_at: "2026-11-01T00:00:00.000Z",
        completed_at: null,
      });
      expect(op.claimed).toBe(true);
      h.clock.advance(60_000);
      expect(await h.recover()).toMatchObject({ released: 1 });
    });

    it("lease takeover is exclusive and only after expiry", async () => {
      await start();
      const base = {
        ...NOVA,
        operation_type: "payment.create" as const,
        request_hash: "0".repeat(64),
        status: "in_progress" as const,
        payment_id: null,
        response_status: null,
        response_body: null,
        created_at: "2026-11-01T00:00:00.000Z",
        completed_at: null,
      };
      await h.store.claimOperation({
        ...base,
        operation_id: "op_l1",
        idempotency_key: "k_l1",
        lease_owner: "w1",
        lease_expires_at: "2026-11-01T00:00:30.000Z",
      });
      expect(
        await h.store.takeOverLease(
          "op_l1",
          "w2",
          "2026-11-01T00:00:10.000Z",
          "2026-11-01T00:01:00.000Z",
        ),
      ).toBe(false);
      const [a, b] = await Promise.all([
        h.store.takeOverLease(
          "op_l1",
          "w2",
          "2026-11-01T00:00:31.000Z",
          "2026-11-01T00:01:31.000Z",
        ),
        h.store.takeOverLease(
          "op_l1",
          "w3",
          "2026-11-01T00:00:31.000Z",
          "2026-11-01T00:01:31.000Z",
        ),
      ]);
      expect([a, b].filter(Boolean)).toHaveLength(1);
      expect(await h.store.renewLease("op_l1", "w1", "2026-11-01T00:05:00.000Z")).toBe(false);
    });

    it("concurrent duplicates: one payment; attempted vs prevented vs actual duplicates are reported separately", async () => {
      await start();
      const pay = pid();
      h.inject(pay, "psp_a", { kind: "approve" });
      const reqs = Array.from({ length: 6 }, (_, i) => createReq(pay, `dup_${pay}`, i === 0));
      const res = await Promise.all(reqs.map((r) => h.handler(r)));
      const statuses = res.map((r) => r.status).sort();
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.every((s) => [200, 201, 409].includes(s))).toBe(true);

      const g = await h.store.countGuardEvents(NOVA);
      expect(g.idempotent_replay + g.idempotency_in_progress).toBe(5);
      expect(await h.store.countActualDuplicates(NOVA)).toEqual({
        payments_multi_authorized: 0,
        orders_multi_payment: 0,
      });
    });

    it("policy pinning: a payment keeps the policy version resolved at request start", async () => {
      await start();
      const pay = pid();
      h.inject(pay, "psp_a", { kind: "approved_then_response_lost" });
      await h.handler(createReq(pay));
      const pinned = (await h.store.getPayment(NOVA, pay))!.policy_version;
      expect(pinned).toBe("pol_merchant_nova_simulation_v1");
      // A new policy without failover is activated while the payment is unresolved.
      const { policyRow } = await import("../fixtures/api.ts");
      await h.store.insertPolicy(policyRow(NOVA, 2, STATIC_NO_FAILOVER, "draft"));
      await h.store.activatePolicy(
        NOVA,
        "pol_merchant_nova_simulation_v2",
        "test",
        "2026-11-01T00:00:05.000Z",
      );
      expect((await h.store.getActivePolicy(NOVA))!.version).toBe(2);
      expect((await h.store.getPayment(NOVA, pay))!.policy_version).toBe(pinned);
      expect((await h.store.getPolicy(NOVA, pinned))!.status).toBe("archived");
    });
  });
}
