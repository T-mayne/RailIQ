import { describe, expect, it } from "vitest";
import {
  InvalidTransitionError,
  nextStatus,
  PAYMENT_EVENTS,
  PAYMENT_STATUSES,
  TERMINAL_STATUSES,
  transition,
  type PaymentStatus,
} from "../../lib/payments/state-machine.ts";

/** The complete allowed set, written out independently of the implementation. */
const ALLOWED: Array<[PaymentStatus, string, PaymentStatus]> = [
  ["routing", "route_selected", "authorizing"],
  ["authorizing", "retry_route_selected", "authorizing"],
  ["unknown", "retry_route_selected", "authorizing"],
  ["routing", "no_eligible_route", "failed"],
  ["authorizing", "auth_authorized", "authorized"],
  ["unknown", "auth_authorized", "authorized"],
  ["authorizing", "auth_declined", "failed"],
  ["unknown", "auth_declined", "failed"],
  ["authorizing", "auth_requires_action", "requires_action"],
  ["unknown", "auth_requires_action", "requires_action"],
  ["authorizing", "auth_unknown", "unknown"],
  ["requires_action", "authentication_completed", "authorizing"],
  ["authorized", "capture_started", "capture_pending"],
  ["capture_pending", "capture_succeeded", "captured"],
  ["capture_pending", "capture_failed", "authorized"],
  ["requires_action", "cancelled", "cancelled"],
  ["authorized", "cancel_started", "cancel_pending"],
  ["cancel_pending", "cancel_succeeded", "cancelled"],
  ["cancel_pending", "cancel_failed", "authorized"],
  ["captured", "refund_partial", "partially_refunded"],
  ["partially_refunded", "refund_partial", "partially_refunded"],
  ["captured", "refund_full", "refunded"],
  ["partially_refunded", "refund_full", "refunded"],
];

describe("payment state machine", () => {
  it("allows exactly the listed transitions (all status × event pairs checked)", () => {
    const allowed = new Map(ALLOWED.map(([f, e, t]) => [`${f}|${e}`, t]));
    let checked = 0;
    for (const from of PAYMENT_STATUSES) {
      for (const event of PAYMENT_EVENTS) {
        checked++;
        expect(nextStatus(from, event), `${from} --${event}-->`).toBe(
          allowed.get(`${from}|${event}`) ?? null,
        );
      }
    }
    expect(checked).toBe(PAYMENT_STATUSES.length * PAYMENT_EVENTS.length);
  });

  it("terminal statuses have no outgoing transitions", () => {
    for (const s of TERMINAL_STATUSES) {
      for (const e of PAYMENT_EVENTS) expect(nextStatus(s, e)).toBeNull();
    }
  });

  it("unknown can never become failed without an authoritative decline, and is never captured directly", () => {
    expect(nextStatus("unknown", "capture_started")).toBeNull();
    expect(nextStatus("unknown", "auth_unknown")).toBeNull();
    expect(nextStatus("unknown", "no_eligible_route")).toBeNull();
  });

  it("no path leads back from captured to an uncaptured state", () => {
    const uncaptured: PaymentStatus[] = [
      "authorized",
      "authorizing",
      "unknown",
      "requires_action",
      "cancelled",
      "failed",
    ];
    for (const e of PAYMENT_EVENTS) {
      const to = nextStatus("captured", e);
      if (to) expect(uncaptured).not.toContain(to);
    }
  });

  it("transition throws a typed error for invalid moves", () => {
    expect(() => transition("captured", "cancel_started")).toThrow(InvalidTransitionError);
    expect(transition("authorized", "capture_started")).toBe("capture_pending");
  });
});
