import { describe, expect, it } from "vitest";
import { decideEvent } from "../../lib/events/apply.ts";
import type { PaymentStatus } from "../../lib/payments/state-machine.ts";
import type { AttemptStatus } from "../../lib/store/types.ts";

const d = (
  type: string,
  ps: PaymentStatus,
  o: Partial<{ seq: number; last: number; active: boolean; as: AttemptStatus; st: string }> = {},
) =>
  decideEvent({
    type,
    provider_status: o.st ?? "authorized",
    sequence: o.seq ?? 2,
    last_processed_sequence: o.last ?? 1,
    payment_status: ps,
    is_active_attempt: o.active ?? true,
    attempt_status: o.as ?? "unknown",
  }).action;

describe("webhook event decisions", () => {
  it("stale sequence always loses", () => {
    expect(d("authorization.failed", "captured", { seq: 1, last: 3 })).toBe("ignore_stale");
    expect(d("authorization.succeeded", "unknown", { seq: 3, last: 3 })).toBe("ignore_stale");
  });
  it("resolves unknowns; never overwrites definitive states", () => {
    expect(d("authorization.succeeded", "unknown")).toBe("resolve_unknown");
    expect(d("authorization.failed", "unknown", { st: "failed" })).toBe("resolve_unknown");
    expect(d("payment.requires_action", "unknown")).toBe("resolve_unknown");
    expect(d("authorization.failed", "captured", { seq: 9, last: 2 })).toBe("conflict");
    expect(d("authorization.failed", "authorized")).toBe("conflict");
    expect(d("authorization.succeeded", "failed")).toBe("conflict");
    expect(d("authorization.succeeded", "captured")).toBe("ignore_already_applied");
    expect(d("authorization.failed", "failed")).toBe("ignore_already_applied");
    expect(d("payment.requires_action", "authorized")).toBe("ignore_stale");
  });
  it("defers states owned by an in-flight request", () => {
    expect(d("authorization.succeeded", "authorizing")).toBe("defer");
    expect(d("authorization.failed", "requires_action")).toBe("defer");
  });
  it("non-active attempts: failure may close the attempt, an authorization is a conflict", () => {
    expect(d("authorization.failed", "authorized", { active: false, as: "unknown" })).toBe(
      "update_attempt_only",
    );
    expect(
      d("authorization.failed", "authorized", { active: false, as: "confirmed_failure" }),
    ).toBe("ignore_already_applied");
    expect(
      d("authorization.succeeded", "authorized", { active: false, as: "confirmed_failure" }),
    ).toBe("conflict");
  });
  it("capture and void only complete their pending states", () => {
    expect(d("capture.succeeded", "capture_pending")).toBe("capture_succeeded");
    expect(d("capture.succeeded", "captured")).toBe("ignore_already_applied");
    expect(d("capture.succeeded", "authorized")).toBe("conflict");
    expect(d("authorization.voided", "cancel_pending")).toBe("cancel_succeeded");
    expect(d("authorization.voided", "cancelled")).toBe("ignore_already_applied");
    expect(d("authorization.voided", "captured")).toBe("conflict");
    expect(d("refund.succeeded", "captured")).toBe("ignore_unsupported");
  });
});
