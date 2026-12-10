import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../lib/clock.ts";
import { AttemptRecorder, InMemoryAttemptStore } from "../../lib/payments/attempt-recorder.ts";
import type { PaymentProcessor } from "../../lib/processors/contract.ts";
import {
  authRequestFor,
  makeProcessor,
  servablePayment,
  smallPopulation,
} from "../fixtures/world.ts";

describe("RailIQ attempt recording", () => {
  it("persists operation intent before the provider is called", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 10);
    const store = new InMemoryAttemptStore();
    const recorder = new AttemptRecorder(store, new VirtualClock());
    const req = authRequestFor(pop, payment);
    let seenDuringCall: string | undefined;
    const spy: PaymentProcessor = {
      ...makeProcessor().processor,
      providerId: "psp_a",
      environment: "simulation",
      authorize: async () => {
        seenDuringCall = store.get(req.attempt_id)?.status;
        throw new Error("socket hang up");
      },
      capture: async () => {
        throw new Error("n/a");
      },
      getPaymentStatus: async () => ({ lookup: "unavailable", definitive: false }),
      voidAuthorization: async () => {
        throw new Error("n/a");
      },
      refund: async () => {
        throw new Error("n/a");
      },
      getHealth: async () => ({ provider_id: "psp_a", status: "operational", reported_at: "" }),
    };
    const record = await recorder.submitAuthorization(spy, req);
    expect(seenDuringCall).toBe("intent_recorded");
    // An exception after send is NOT a failure: the provider may have executed.
    expect(record.status).toBe("unknown");
  });

  it("lost response after authorization: unknown, then verified as authorized via status lookup", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 11);
    const { processor, clock } = makeProcessor({
      injections: { [payment.payment_id]: { psp_a: { kind: "approved_then_response_lost" } } },
    });
    const store = new InMemoryAttemptStore();
    const recorder = new AttemptRecorder(store, clock);
    const req = authRequestFor(pop, payment);

    const first = await recorder.submitAuthorization(processor, req);
    expect(first.status).toBe("unknown");
    expect(first.normalized_reason).toBe("unknown_outcome");
    // Provider truth differs from RailIQ's current knowledge:
    expect(processor.inspect(req.provider_operation_key)!.status).toBe("authorized");

    const verified = await recorder.verifyUnknown(processor, req.attempt_id);
    expect(verified.status).toBe("authorized");
    expect(verified.provider_reference).toBe(
      processor.inspect(req.provider_operation_key)!.provider_reference,
    );
    expect(verified.events.map((e) => e.type)).toEqual([
      "intent_recorded",
      "provider_result",
      "status_resolved",
    ]);
  });

  it("a not_found lookup leaves the attempt unknown (never assumed failed)", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 12);
    const { processor, clock } = makeProcessor({
      injections: { [payment.payment_id]: { psp_a: { kind: "request_lost" } } },
    });
    const recorder = new AttemptRecorder(new InMemoryAttemptStore(), clock);
    const req = authRequestFor(pop, payment);
    await recorder.submitAuthorization(processor, req);
    const after = await recorder.verifyUnknown(processor, req.attempt_id);
    expect(after.status).toBe("unknown");
    expect(after.events.at(-1)).toMatchObject({
      type: "status_verification",
      new_status: "unknown",
    });
  });

  it("records confirmed declines with raw and normalized codes kept separately", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 13);
    const { processor, clock } = makeProcessor({
      injections: {
        [payment.payment_id]: { "*": { kind: "shared_issuer_decline", reason: "suspected_fraud" } },
      },
    });
    const recorder = new AttemptRecorder(new InMemoryAttemptStore(), clock);
    const rec = await recorder.submitAuthorization(processor, authRequestFor(pop, payment));
    expect(rec).toMatchObject({
      status: "confirmed_failure",
      raw_code: "59_suspected_fraud",
      normalized_reason: "suspected_fraud",
      failure_class: "issuer_decline",
    });
  });

  it("refuses a duplicate operation key in RailIQ's own store", async () => {
    const pop = smallPopulation();
    const payment = servablePayment(pop, 14);
    const { processor, clock } = makeProcessor();
    const recorder = new AttemptRecorder(new InMemoryAttemptStore(), clock);
    const req = authRequestFor(pop, payment);
    await recorder.submitAuthorization(processor, req);
    await expect(
      recorder.submitAuthorization(processor, { ...req, attempt_id: "att_dup" }),
    ).rejects.toThrow(/Duplicate provider operation key/);
  });
});
