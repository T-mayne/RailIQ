import { describe, expect, it } from "vitest";
import type { AuthorizationRequest, PaymentProcessor } from "../../lib/processors/contract.ts";

/**
 * Reusable adapter contract suite (Section 06: "Test all adapters against the same contract").
 * PSP B, PSP C and the Stripe sandbox adapter will be run through this same suite.
 */
export interface ContractHarness {
  name: string;
  /** Fresh processor plus a request the processor will approve (deterministically). */
  approvable(): { processor: PaymentProcessor; request: AuthorizationRequest };
  /** Fresh processor plus a request the processor will definitively decline. */
  declinable(): { processor: PaymentProcessor; request: AuthorizationRequest };
}

const HIDDEN_KEYS = [
  "probability",
  "approval_probability",
  "target",
  "shared_condition",
  "hidden",
  "potential_outcomes",
  "segment_rate",
];

export function runProcessorContractTests(h: ContractHarness): void {
  describe(`PaymentProcessor contract: ${h.name}`, () => {
    it("authorizes and exposes the authorization through status lookup", async () => {
      const { processor, request } = h.approvable();
      const result = await processor.authorize(request);
      expect(result.outcome).toBe("authorized");
      const status = await processor.getPaymentStatus(request.provider_operation_key);
      expect(status).toMatchObject({
        lookup: "ok",
        found: true,
        status: "authorized",
        definitive: true,
      });
    });

    it("replays an identical request idempotently without a second authorization", async () => {
      const { processor, request } = h.approvable();
      const first = await processor.authorize(request);
      const second = await processor.authorize(request);
      expect(second.outcome).toBe(first.outcome);
      expect(second.provider_reference).toBe(first.provider_reference);
    });

    it("rejects a reused operation key with a different payload", async () => {
      const { processor, request } = h.approvable();
      await processor.authorize(request);
      const conflict = await processor.authorize({
        ...request,
        amount_minor: request.amount_minor + 1,
      });
      expect(conflict).toMatchObject({ outcome: "rejected", raw_code: "idempotency_conflict" });
    });

    it("returns a confirmed decline with normalized reason and failure class", async () => {
      const { processor, request } = h.declinable();
      const result = await processor.authorize(request);
      expect(result.outcome).toBe("declined");
      if (result.outcome === "declined") {
        expect(result.normalized_reason).not.toBe("approved");
        expect(["issuer_decline", "technical", "capability"]).toContain(result.failure_class);
        expect(result.raw_code.length).toBeGreaterThan(0);
      }
    });

    it("captures up to the authorized amount, once, and blocks over-capture", async () => {
      const { processor, request } = h.approvable();
      const auth = await processor.authorize(request);
      if (auth.outcome !== "authorized") throw new Error("expected authorization");
      const over = await processor.capture({
        provider_operation_key: `${request.provider_operation_key}:cap_over`,
        provider_reference: auth.provider_reference,
        amount_minor: request.amount_minor + 1,
      });
      expect(over.outcome).toBe("failed");
      const cap = await processor.capture({
        provider_operation_key: `${request.provider_operation_key}:cap`,
        provider_reference: auth.provider_reference,
        amount_minor: request.amount_minor,
      });
      expect(cap.outcome).toBe("succeeded");
      const again = await processor.capture({
        provider_operation_key: `${request.provider_operation_key}:cap2`,
        provider_reference: auth.provider_reference,
        amount_minor: request.amount_minor,
      });
      expect(again.outcome).toBe("failed");
    });

    it("refunds up to the captured amount and blocks over-refund", async () => {
      const { processor, request } = h.approvable();
      const auth = await processor.authorize(request);
      if (auth.outcome !== "authorized") throw new Error("expected authorization");
      await processor.capture({
        provider_operation_key: `${request.provider_operation_key}:cap`,
        provider_reference: auth.provider_reference,
        amount_minor: request.amount_minor,
      });
      const part = await processor.refund({
        provider_operation_key: `${request.provider_operation_key}:ref1`,
        provider_reference: auth.provider_reference,
        amount_minor: 1,
      });
      expect(part.outcome).toBe("succeeded");
      const over = await processor.refund({
        provider_operation_key: `${request.provider_operation_key}:ref2`,
        provider_reference: auth.provider_reference,
        amount_minor: request.amount_minor,
      });
      expect(over.outcome).toBe("failed");
    });

    it("voids an uncaptured authorization only", async () => {
      const { processor, request } = h.approvable();
      const auth = await processor.authorize(request);
      if (auth.outcome !== "authorized") throw new Error("expected authorization");
      const v = await processor.voidAuthorization({
        provider_operation_key: `${request.provider_operation_key}:void`,
        provider_reference: auth.provider_reference,
      });
      expect(v.outcome).toBe("succeeded");
      const cap = await processor.capture({
        provider_operation_key: `${request.provider_operation_key}:cap`,
        provider_reference: auth.provider_reference,
        amount_minor: request.amount_minor,
      });
      expect(cap.outcome).toBe("failed");
    });

    it("does not treat an unknown reference as a definitive failure", async () => {
      const { processor } = h.approvable();
      const status = await processor.getPaymentStatus("never_seen_reference");
      expect(status.definitive).toBe(false);
    });

    it("never leaks hidden simulation fields in results", async () => {
      const { processor, request } = h.approvable();
      const result = await processor.authorize(request);
      const status = await processor.getPaymentStatus(request.provider_operation_key);
      const text = JSON.stringify([result, status]);
      for (const k of HIDDEN_KEYS) expect(text).not.toContain(`"${k}"`);
    });

    it("reports health", async () => {
      const { processor } = h.approvable();
      const health = await processor.getHealth();
      expect(["operational", "degraded", "outage"]).toContain(health.status);
    });
  });
}
