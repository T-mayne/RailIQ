import type { CurrencyCode } from "../money/currency.ts";
import type { CardNetwork, CountryCode, ProviderId } from "../payments/types.ts";
import type { NormalizedReason } from "../processors/contract.ts";
import type { PaymentStatus } from "../payments/state-machine.ts";
import type { AttemptRow, AttemptStatus, CredentialRow, PaymentRow } from "../store/types.ts";

/**
 * One payment with everything the analytics layer needs (ANA-01). Loaded by ONE scoped store
 * query (`listPaymentFacts`); every KPI, breakdown and drill-down list is computed from the
 * same facts by the pure functions in compute.ts, so a KPI and its drill-down cannot disagree.
 */
export interface AttemptFact {
  attempt_id: string;
  attempt_index: number;
  attempt_context: "first_attempt" | "retry";
  processor_id: ProviderId;
  status: AttemptStatus;
  normalized_reason: NormalizedReason | null;
  failure_class: string | null;
  latency_ms: number | null;
  estimated_fee_minor: number;
  fee_currency: CurrencyCode;
  actual_fee_minor: number | null;
  created_at: string;
}

export interface PaymentFact {
  payment_id: string;
  order_id: string;
  run_id: string | null;
  amount_minor: number;
  currency: CurrencyCode;
  status: PaymentStatus;
  processor_id: ProviderId | null;
  failure_reason: string | null;
  amount_captured_minor: number;
  policy_version: string;
  /** Strategy of the first routing decision (null when no decision was recorded). */
  strategy: string | null;
  issuer_country: CountryCode;
  card_network: CardNetwork;
  funding_type: "credit" | "debit" | "prepaid";
  created_at: string;
  /** First time the payment left routing/authorizing (overall completion), or null. */
  first_outcome_at: string | null;
  /** The payment entered `unknown` at some point (lost response / timeout). */
  ever_unknown: boolean;
  attempts: AttemptFact[];
}

export interface FactQuery {
  /** Inclusive start / exclusive end of created_at (ISO-8601 UTC). */
  from?: string;
  to?: string;
  run_id?: string;
  /** Safety cap; the store refuses larger result sets (prototype-scale aggregation). */
  limit?: number;
}

export const MAX_FACTS = 250_000;

const LEFT_FLIGHT = new Set(["routing", "authorizing"]);

/** Completion facts derived from a payment's lifecycle events. */
export function outcomeFromEvents(events: Array<{ new_status: string; occurred_at: string }>): {
  first_outcome_at: string | null;
  ever_unknown: boolean;
} {
  const sorted = [...events].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  return {
    first_outcome_at: sorted.find((e) => !LEFT_FLIGHT.has(e.new_status))?.occurred_at ?? null,
    ever_unknown: sorted.some((e) => e.new_status === "unknown"),
  };
}

/** Assemble a fact from store rows (shared by both store implementations). */
export function toFact(
  p: PaymentRow,
  cred: Pick<CredentialRow, "issuer_country" | "card_network" | "funding_type"> | undefined,
  strategy: string | null,
  attempts: AttemptRow[],
  outcome: { first_outcome_at: string | null; ever_unknown: boolean },
): PaymentFact {
  if (!cred) throw new Error(`payment ${p.payment_id} has no credential in scope`);
  return {
    payment_id: p.payment_id,
    order_id: p.order_id,
    run_id: p.run_id ?? null,
    amount_minor: p.amount_minor,
    currency: p.currency,
    status: p.status,
    processor_id: p.processor_id,
    failure_reason: p.failure_reason,
    amount_captured_minor: p.amount_captured_minor,
    policy_version: p.policy_version,
    strategy,
    issuer_country: cred.issuer_country,
    card_network: cred.card_network,
    funding_type: cred.funding_type,
    created_at: p.created_at,
    first_outcome_at: outcome.first_outcome_at,
    ever_unknown: outcome.ever_unknown,
    attempts: [...attempts]
      .sort((a, b) => a.attempt_index - b.attempt_index)
      .map((a) => ({
        attempt_id: a.attempt_id,
        attempt_index: a.attempt_index,
        attempt_context: a.attempt_context,
        processor_id: a.processor_id,
        status: a.status,
        normalized_reason: a.normalized_reason,
        failure_class: a.failure_class,
        latency_ms: a.latency_ms,
        estimated_fee_minor: a.estimated_fee_minor,
        fee_currency: a.fee_currency,
        actual_fee_minor: a.actual_fee_minor,
        created_at: a.created_at,
      })),
  };
}
