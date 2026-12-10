import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../lib/clock.ts";
import {
  authRequestFor,
  makeProcessor,
  servablePayment,
  smallPopulation,
} from "../fixtures/world.ts";
import { runProcessorContractTests } from "./processor-contract.ts";

for (const provider of ["psp_a", "psp_b", "psp_c"] as const) {
  runProcessorContractTests({
    name: `simulated ${provider}`,
    approvable() {
      const pop = smallPopulation();
      const payment = servablePayment(pop, 0, provider);
      const { processor } = makeProcessor(
        { injections: { [payment.payment_id]: { [provider]: { kind: "approve" } } } },
        provider,
      );
      return { processor, request: authRequestFor(pop, payment, {}, provider) };
    },
    declinable() {
      const pop = smallPopulation();
      const payment = servablePayment(pop, 1, provider);
      const { processor } = makeProcessor(
        {
          injections: {
            [payment.payment_id]: {
              "*": { kind: "shared_issuer_decline", reason: "insufficient_funds" },
            },
          },
        },
        provider,
      );
      return { processor, request: authRequestFor(pop, payment, {}, provider) };
    },
  });
}

describe("simulated psp_a: failure semantics", () => {
  it("technical failure is a confirmed failure with no provider-side authorization", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 2);
    const { processor } = makeProcessor({
      injections: { [payment.payment_id]: { psp_a: { kind: "technical_failure" } } },
    });
    const req = authRequestFor(pop, payment);
    const result = await processor.authorize(req);
    expect(result).toMatchObject({
      outcome: "declined",
      normalized_reason: "confirmed_technical_failure",
      failure_class: "technical",
    });
    const record = processor.inspect(req.provider_operation_key)!;
    expect(record.status).toBe("failed");
    expect(record.amount_authorized_minor).toBe(0);
  });

  it("approved-then-response-lost: RailIQ sees unknown, provider actually authorized", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 3);
    const { processor } = makeProcessor({
      injections: { [payment.payment_id]: { psp_a: { kind: "approved_then_response_lost" } } },
    });
    const req = authRequestFor(pop, payment);
    const result = await processor.authorize(req);
    expect(result).toMatchObject({
      outcome: "unknown",
      provider_reference: null,
      error: "timeout",
    });
    // Independent provider-side truth:
    const record = processor.inspect(req.provider_operation_key)!;
    expect(record.status).toBe("authorized");
    expect(record.amount_authorized_minor).toBe(payment.amount_minor);
    // Contract-level recovery: status lookup by the stable operation key.
    const status = await processor.getPaymentStatus(req.provider_operation_key);
    expect(status).toMatchObject({ found: true, status: "authorized", definitive: true });
    // Idempotent replay returns the stored result and does not authorize twice.
    const replay = await processor.authorize(req);
    expect(replay.outcome).toBe("authorized");
    expect(
      processor.inspectAll().filter((r) => r.merchant_reference === payment.payment_id),
    ).toHaveLength(1);
  });

  it("request lost before reaching the provider: nothing recorded, lookup is not definitive", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 4);
    const { processor } = makeProcessor({
      injections: { [payment.payment_id]: { psp_a: { kind: "request_lost" } } },
    });
    const req = authRequestFor(pop, payment);
    expect((await processor.authorize(req)).outcome).toBe("unknown");
    expect(processor.inspect(req.provider_operation_key)).toBeUndefined();
    const status = await processor.getPaymentStatus(req.provider_operation_key);
    expect(status).toEqual({ lookup: "ok", found: false, definitive: false });
  });

  it("status visibility lag: a just-created record is not yet visible, then becomes visible", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 5);
    const clock = new VirtualClock();
    const { processor } = makeProcessor(
      {
        providers: { psp_a: { status_visibility_lag_ms: 5_000 } },
        injections: { [payment.payment_id]: { psp_a: { kind: "approved_then_response_lost" } } },
      },
      "psp_a",
      clock,
    );
    const req = authRequestFor(pop, payment);
    await processor.authorize(req);
    expect((await processor.getPaymentStatus(req.provider_operation_key)).definitive).toBe(false);
    clock.advance(10_000);
    expect(await processor.getPaymentStatus(req.provider_operation_key)).toMatchObject({
      status: "authorized",
    });
  });

  it("status lookup can be unavailable, which is never definitive", async () => {
    const { processor } = makeProcessor({
      providers: { psp_a: { status_lookup_available: false } },
    });
    expect(await processor.getPaymentStatus("anything")).toEqual({
      lookup: "unavailable",
      definitive: false,
    });
  });

  it("authentication required -> customer completes -> resume authorizes the same provider payment", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 6);
    const { processor } = makeProcessor({
      injections: { [payment.payment_id]: { psp_a: { kind: "authentication_required" } } },
    });
    const req = authRequestFor(pop, payment);
    const first = await processor.authorize(req);
    expect(first.outcome).toBe("requires_action");
    if (first.outcome !== "requires_action") return;
    processor.completeAuthentication(first.next_action.authentication_id, true);
    const resumed = await processor.authorize({
      ...req,
      provider_operation_key: `${req.provider_operation_key}:after_auth`,
      authentication: { authentication_id: first.next_action.authentication_id },
    });
    expect(resumed.provider_reference).toBe(first.provider_reference);
    expect(["authorized", "declined"]).toContain(resumed.outcome);
  });

  it("failed authentication cannot be resumed into an authorization", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 7);
    const { processor } = makeProcessor({
      injections: { [payment.payment_id]: { psp_a: { kind: "authentication_required" } } },
    });
    const req = authRequestFor(pop, payment);
    const first = await processor.authorize(req);
    if (first.outcome !== "requires_action") throw new Error("expected requires_action");
    processor.completeAuthentication(first.next_action.authentication_id, false);
    const resumed = await processor.authorize({
      ...req,
      provider_operation_key: `${req.provider_operation_key}:after_auth`,
      authentication: { authentication_id: first.next_action.authentication_id },
    });
    expect(resumed).toMatchObject({
      outcome: "declined",
      normalized_reason: "authentication_failed",
    });
  });

  it("rejects routes the provider cannot serve (capability) before any issuer decision", async () => {
    const pop = smallPopulation();
    const inr = pop.requests.find((p) => p.currency === "INR")!;
    const { processor } = makeProcessor();
    const result = await processor.authorize(authRequestFor(pop, inr));
    expect(result).toMatchObject({
      outcome: "declined",
      normalized_reason: "route_not_supported",
      failure_class: "capability",
    });
  });

  it("a PSP-specific token from another provider is not portable", async () => {
    const pop = smallPopulation();
    const foreign = pop.requests.find((p) => {
      const c = pop.credentials.find((x) => x.credential_id === p.credential_id)!;
      return c.token_type === "psp_token" && c.token_provider !== "psp_a" && p.currency === "USD";
    })!;
    const { processor } = makeProcessor();
    const result = await processor.authorize(authRequestFor(pop, foreign));
    expect(result).toMatchObject({ outcome: "declined", normalized_reason: "route_not_supported" });
  });

  it("an outage scenario produces processor_unavailable and degraded health", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 8);
    const { processor } = makeProcessor({ providers: { psp_a: { outage: true } } });
    const result = await processor.authorize(authRequestFor(pop, payment));
    expect(result).toMatchObject({
      outcome: "declined",
      normalized_reason: "processor_unavailable",
    });
    expect((await processor.getHealth()).status).toBe("outage");
  });
});

describe("simulated psp_a: determinism and shared conditions", () => {
  async function runBatch(order: "forward" | "reverse") {
    const pop = smallPopulation();
    const { processor } = makeProcessor();
    const batch = pop.requests.slice(0, 400);
    const seq = order === "forward" ? batch : [...batch].reverse();
    const out = new Map<string, string>();
    for (const p of seq) {
      const r = await processor.authorize(authRequestFor(pop, p));
      out.set(p.payment_id, `${r.outcome}:${"raw_code" in r ? r.raw_code : ""}`);
    }
    return out;
  }

  it("outcomes are reproducible and independent of execution order", async () => {
    const a = await runBatch("forward");
    const b = await runBatch("reverse");
    expect([...a.entries()].sort()).toEqual([...b.entries()].sort());
  });

  it("produces a mix of stochastic outcomes under the normal scenario", async () => {
    const out = await runBatch("forward");
    const outcomes = new Set([...out.values()].map((v) => v.split(":")[0]));
    expect(outcomes.has("authorized")).toBe(true);
    expect(outcomes.has("declined")).toBe(true);
  });

  it("a shared issuer condition persists across independent providers", async () => {
    const pop = smallPopulation();
    const { world } = makeProcessor();
    // Find a payment with a natural shared condition and check it is provider-independent.
    const hit = pop.requests.find((p) => {
      const c = pop.credentials.find((x) => x.credential_id === p.credential_id)!;
      return world.sharedCondition(p.payment_id, c, p.amount_minor, p.currency) !== null;
    });
    expect(hit).toBeDefined();
    const c = pop.credentials.find((x) => x.credential_id === hit!.credential_id)!;
    const viaA = makeProcessor({}, "psp_a").world.sharedCondition(
      hit!.payment_id,
      c,
      hit!.amount_minor,
      hit!.currency,
    );
    const viaB = makeProcessor({}, "psp_b").world.sharedCondition(
      hit!.payment_id,
      c,
      hit!.amount_minor,
      hit!.currency,
    );
    expect(viaA).toBe(viaB);
  });

  it("separate processor instances keep independent provider-side stores", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 9);
    const one = makeProcessor({
      injections: { [payment.payment_id]: { "*": { kind: "approve" } } },
    }).processor;
    const two = makeProcessor().processor;
    const req = authRequestFor(pop, payment);
    await one.authorize(req);
    expect(one.inspect(req.provider_operation_key)).toBeDefined();
    expect(two.inspect(req.provider_operation_key)).toBeUndefined();
  });

  it("conditional model keeps every route probability bounded in (0,1]", () => {
    const pop = smallPopulation();
    const { world } = makeProcessor();
    for (const p of pop.requests.slice(0, 500)) {
      const c = pop.credentials.find((x) => x.credential_id === p.credential_id)!;
      for (const prov of ["psp_a", "psp_b", "psp_c"] as const) {
        const t = world.targetApproval(c, prov, p.amount_minor, p.currency);
        const q = world.sharedDeclineProbability(c, p.amount_minor, p.currency);
        expect(t).toBeGreaterThan(0);
        expect(t).toBeLessThanOrEqual(0.995);
        expect(q).toBeGreaterThanOrEqual(0);
        expect(t / (1 - q)).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("simulated psp_a: virtual time", () => {
  it("a lost response consumes the full timeout on the virtual clock", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 15);
    const clock = new VirtualClock("2026-11-01T00:00:00.000Z");
    const { processor } = makeProcessor(
      { injections: { [payment.payment_id]: { psp_a: { kind: "approved_then_response_lost" } } } },
      "psp_a",
      clock,
    );
    await processor.authorize(authRequestFor(pop, payment));
    expect(clock.now().toISOString()).toBe("2026-11-01T00:00:03.000Z");
  });
});
