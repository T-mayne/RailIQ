import type { AttemptStatus } from "../store/types.ts";
import type { PaymentStatus } from "../payments/state-machine.ts";
import { z } from "zod";

/**
 * What to do with one provider webhook event (spec §14 step 14, ADR-032). Pure: given the
 * event and RailIQ's current view, decide; the service performs the effects.
 *
 * Safety rules:
 *  - Older news never wins: an event whose per-reference `sequence` is not newer than the last
 *    processed one is stale, and an event that would move a payment backwards is ignored.
 *  - A webhook may RESOLVE an unknown (the same evidence a status lookup gives), but it never
 *    overrides a definitive state. Contradicting evidence is a conflict for status lookup /
 *    manual review, never an automatic overwrite (e.g. a late failure on a captured payment).
 *  - In-flight states owned by a live request (authorizing, requires_action) are deferred.
 */
export const ProviderEventBody = z
  .object({
    event_id: z.string().min(1).max(200),
    provider_id: z.enum(["psp_a", "psp_b", "psp_c"]),
    type: z.string().min(1).max(100),
    provider_reference: z.string().min(1).max(200),
    provider_operation_key: z.string().min(1).max(300),
    merchant_reference: z.string().min(1).max(200),
    status: z.string().min(1).max(50),
    raw_code: z.string().max(100),
    amount_authorized_minor: z.number().int().nonnegative(),
    amount_captured_minor: z.number().int().nonnegative(),
    amount_refunded_minor: z.number().int().nonnegative(),
    currency: z.string().length(3),
    sequence: z.number().int().positive(),
    created_at: z.string().min(1).max(40),
  })
  .strip(); // unknown fields are dropped, never stored (redaction by allow-list)
export type ProviderEventBody = z.infer<typeof ProviderEventBody>;

export type EventDecision =
  | { action: "ignore_stale"; why: string }
  | { action: "ignore_unsupported"; why: string }
  | { action: "ignore_already_applied"; why: string }
  | { action: "defer"; why: string }
  | { action: "conflict"; why: string }
  | { action: "resolve_unknown"; resolved: AttemptStatus }
  | { action: "update_attempt_only"; resolved: AttemptStatus }
  | { action: "capture_succeeded" }
  | { action: "cancel_succeeded" };

const POST_AUTH: PaymentStatus[] = [
  "authorized",
  "capture_pending",
  "captured",
  "cancel_pending",
  "cancelled",
  "partially_refunded",
  "refunded",
] as PaymentStatus[];

export function decideEvent(input: {
  type: string;
  provider_status: string;
  sequence: number;
  last_processed_sequence: number;
  payment_status: PaymentStatus;
  is_active_attempt: boolean;
  attempt_status: AttemptStatus;
}): EventDecision {
  const { type, payment_status: ps, attempt_status: as } = input;
  if (input.sequence <= input.last_processed_sequence) {
    return {
      action: "ignore_stale",
      why: `sequence ${input.sequence} <= ${input.last_processed_sequence}`,
    };
  }
  const attemptOpen = as === "unknown" || as === "intent_recorded";
  switch (type) {
    case "authorization.succeeded":
      if (!input.is_active_attempt) {
        if (as === "authorized")
          return { action: "ignore_already_applied", why: "attempt already authorized" };
        // An authorization on a superseded attempt would be a second authorization: never automatic.
        return { action: "conflict", why: `authorization reported for non-active attempt (${as})` };
      }
      if (ps === "unknown") return { action: "resolve_unknown", resolved: "authorized" };
      if (ps === "authorizing" || ps === "requires_action")
        return { action: "defer", why: `payment ${ps} is owned by an in-flight request` };
      if (POST_AUTH.includes(ps))
        return { action: "ignore_already_applied", why: `payment already ${ps}` };
      return { action: "conflict", why: `authorization reported but payment is ${ps}` };

    case "authorization.failed":
      if (!input.is_active_attempt) {
        if (as === "confirmed_failure")
          return { action: "ignore_already_applied", why: "attempt already failed" };
        if (attemptOpen) return { action: "update_attempt_only", resolved: "confirmed_failure" };
        return { action: "conflict", why: `failure reported for non-active attempt (${as})` };
      }
      if (ps === "unknown") return { action: "resolve_unknown", resolved: "confirmed_failure" };
      if (ps === "authorizing" || ps === "requires_action")
        return { action: "defer", why: `payment ${ps} is owned by an in-flight request` };
      if (ps === "failed")
        return { action: "ignore_already_applied", why: "payment already failed" };
      return {
        action: "conflict",
        why: `failure reported but payment is ${ps}; never overwritten`,
      };

    case "payment.requires_action":
      if (!input.is_active_attempt) return { action: "ignore_stale", why: "non-active attempt" };
      if (ps === "unknown") return { action: "resolve_unknown", resolved: "requires_action" };
      if (ps === "requires_action")
        return { action: "ignore_already_applied", why: "already requires_action" };
      if (ps === "authorizing") return { action: "defer", why: "payment authorizing" };
      return { action: "ignore_stale", why: `payment already moved on to ${ps}` };

    case "capture.succeeded":
      if (ps === "capture_pending") return { action: "capture_succeeded" };
      if (ps === "captured" || ps === "partially_refunded" || ps === "refunded")
        return { action: "ignore_already_applied", why: `payment already ${ps}` };
      return { action: "conflict", why: `capture reported but payment is ${ps}` };

    case "authorization.voided":
      if (ps === "cancel_pending") return { action: "cancel_succeeded" };
      if (ps === "cancelled")
        return { action: "ignore_already_applied", why: "payment already cancelled" };
      return { action: "conflict", why: `void reported but payment is ${ps}` };

    default:
      return { action: "ignore_unsupported", why: `event type ${type} is not handled in V1` };
  }
}
