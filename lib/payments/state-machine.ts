/**
 * Canonical payment state machine (spec §09 / API_SPEC §2).
 *
 * Pure and exhaustive: every allowed transition is listed here and nowhere else. Stores apply
 * transitions with compare-and-set on the current status, so two concurrent operations can
 * never both move a payment out of the same state.
 */

export const PAYMENT_STATUSES = [
  "routing",
  "authorizing",
  "requires_action",
  "authorized",
  "unknown",
  "failed",
  "capture_pending",
  "captured",
  "cancel_pending",
  "cancelled",
  "partially_refunded",
  "refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_EVENTS = [
  "route_selected",
  "no_eligible_route",
  "auth_authorized",
  "auth_declined",
  "auth_requires_action",
  "auth_unknown",
  "retry_route_selected",
  "authentication_completed",
  "capture_started",
  "capture_succeeded",
  "capture_failed",
  "cancelled",
  "cancel_started",
  "cancel_succeeded",
  "cancel_failed",
  "refund_partial",
  "refund_full",
] as const;
export type PaymentEvent = (typeof PAYMENT_EVENTS)[number];

/** event -> (from -> to). Absent pairs are invalid transitions. */
const TRANSITIONS: Record<PaymentEvent, Partial<Record<PaymentStatus, PaymentStatus>>> = {
  route_selected: { routing: "authorizing" },
  no_eligible_route: { routing: "failed" },
  // Authorization results. `unknown` resolves only from authoritative provider evidence.
  auth_authorized: { authorizing: "authorized", unknown: "authorized" },
  auth_declined: { authorizing: "failed", unknown: "failed" },
  auth_requires_action: { authorizing: "requires_action", unknown: "requires_action" },
  auth_unknown: { authorizing: "unknown" },
  // The single V1 retry after a CONFIRMED failure (M5): switch the active attempt to a new
  // route. From `unknown` only after the original provider confirmed no authorization.
  retry_route_selected: { authorizing: "authorizing", unknown: "authorizing" },
  // Resume after simulated customer authentication (M5).
  authentication_completed: { requires_action: "authorizing" },
  capture_started: { authorized: "capture_pending" },
  capture_succeeded: { capture_pending: "captured" },
  // A confirmed capture failure leaves the authorization in place.
  capture_failed: { capture_pending: "authorized" },
  // No provider authorization exists yet in requires_action, so it cancels locally.
  cancelled: { requires_action: "cancelled" },
  // Voiding an authorization goes through cancel_pending so a capture cannot start while the
  // void is in flight (ADR-019).
  cancel_started: { authorized: "cancel_pending" },
  cancel_succeeded: { cancel_pending: "cancelled" },
  cancel_failed: { cancel_pending: "authorized" },
  refund_partial: { captured: "partially_refunded", partially_refunded: "partially_refunded" },
  refund_full: { captured: "refunded", partially_refunded: "refunded" },
};

export const TERMINAL_STATUSES: ReadonlySet<PaymentStatus> = new Set([
  "failed",
  "cancelled",
  "refunded",
]);

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: PaymentStatus,
    readonly event: PaymentEvent,
  ) {
    super(`Invalid payment transition: ${event} from ${from}`);
    this.name = "InvalidTransitionError";
  }
}

/** Next status for `event` from `from`, or null if not allowed. */
export function nextStatus(from: PaymentStatus, event: PaymentEvent): PaymentStatus | null {
  return TRANSITIONS[event][from] ?? null;
}

export function transition(from: PaymentStatus, event: PaymentEvent): PaymentStatus {
  const to = nextStatus(from, event);
  if (to === null) throw new InvalidTransitionError(from, event);
  return to;
}

/** Statuses from which `event` is allowed (used for compare-and-set guards and docs). */
export function sourcesOf(event: PaymentEvent): PaymentStatus[] {
  return Object.keys(TRANSITIONS[event]) as PaymentStatus[];
}
