import type { NormalizedReason } from "../processors/contract.ts";
import type { AttemptStatus } from "../store/types.ts";

/**
 * Conservative retry policy (spec §13 step 12, ROUTING_ENGINE §7, RETRY-02/03). Pure.
 * V1 permits at most ONE additional authorization attempt, and only after a definitive
 * failure for a reason where another route can plausibly help. An uncertain outcome is never
 * re-sent to another provider: it is verified on the original one first.
 */
export type RetryAction = "stop" | "retry_alternative" | "customer_action" | "verify_original";

const TABLE: Record<NormalizedReason, RetryAction> = {
  approved: "stop",
  processor_unavailable: "retry_alternative",
  confirmed_technical_failure: "retry_alternative",
  route_not_supported: "retry_alternative", // should not happen after eligibility: alert
  insufficient_funds: "customer_action",
  invalid_credentials: "customer_action",
  expired_card: "customer_action",
  authentication_required: "customer_action",
  suspected_fraud: "stop",
  issuer_retry_prohibited: "stop",
  authentication_failed: "stop",
  unclassified_decline: "stop",
  unknown_outcome: "verify_original",
};

export function retryAction(reason: NormalizedReason | null): RetryAction {
  return reason ? TABLE[reason] : "stop";
}

export interface RetryDecision {
  action: RetryAction;
  /** True only when every V1 condition for an extra attempt holds (alternative checked later). */
  allowed: boolean;
  why: string;
  alert?: "route_not_supported_after_eligibility";
}

export function retryDecision(input: {
  attempt_status: AttemptStatus;
  normalized_reason: NormalizedReason | null;
  attempts_made: number;
  retry_budget: number;
}): RetryDecision {
  if (input.attempt_status === "unknown" || input.attempt_status === "intent_recorded") {
    return {
      action: "verify_original",
      allowed: false,
      why: "outcome_uncertain_verify_original_provider",
    };
  }
  if (input.attempt_status === "authorized")
    return { action: "stop", allowed: false, why: "authorized" };
  if (input.attempt_status === "requires_action") {
    return { action: "customer_action", allowed: false, why: "authentication_required" };
  }
  // Definitive failure (confirmed_failure / rejected_not_executed).
  const reason =
    input.normalized_reason ??
    (input.attempt_status === "rejected_not_executed" ? "route_not_supported" : null);
  const action = retryAction(reason);
  if (action !== "retry_alternative")
    return { action, allowed: false, why: `reason_${reason ?? "missing"}` };
  if (input.attempts_made - 1 >= input.retry_budget) {
    return { action, allowed: false, why: "retry_budget_exhausted" };
  }
  return {
    action,
    allowed: true,
    why: `reason_${reason}`,
    ...(reason === "route_not_supported"
      ? { alert: "route_not_supported_after_eligibility" as const }
      : {}),
  };
}
