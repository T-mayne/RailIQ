/**
 * Central metric definitions (spec §17, ANA-01/02). Every number shown by the dashboard,
 * exports, experiments (M8) and Copilot (M13) must come from a metric defined here and computed
 * by compute.ts. Each entry states its numerator, denominator, unit of counting and caveats.
 */
export type MetricUnit = "count" | "money" | "rate" | "ms";
export type CountedBy = "payments" | "attempts" | "operations";

export interface MetricDefinition {
  id: string;
  label: string;
  unit: MetricUnit;
  counted_by: CountedBy;
  numerator: string;
  denominator: string | null;
  /** Caveats shown next to the number. */
  notes?: string;
  /** Modeled (assumption-based) rather than observed from records. */
  modeled?: boolean;
}

const d = (m: MetricDefinition) => m;

export const METRICS = {
  payment_requests: d({
    id: "payment_requests",
    label: "Payment requests",
    unit: "count",
    counted_by: "payments",
    numerator: "Distinct canonical payments created (all incoming requests, including not routed)",
    denominator: null,
  }),
  not_routed: d({
    id: "not_routed",
    label: "Not routed",
    unit: "count",
    counted_by: "payments",
    numerator:
      "Payments with no authorization attempt (no eligible route, expired credential, no healthy route)",
    denominator: null,
    notes: "Reported separately, never silently excluded.",
  }),
  attempted_volume: d({
    id: "attempted_volume",
    label: "Attempted volume",
    unit: "money",
    counted_by: "payments",
    numerator: "Amount of payments with at least one submitted attempt (reporting currency)",
    denominator: null,
  }),
  authorized_volume: d({
    id: "authorized_volume",
    label: "Authorized volume",
    unit: "money",
    counted_by: "payments",
    numerator: "Amount of payments with an authorized attempt",
    denominator: null,
  }),
  captured_volume: d({
    id: "captured_volume",
    label: "Captured volume",
    unit: "money",
    counted_by: "payments",
    numerator: "Captured amount",
    denominator: null,
  }),
  capture_rate: d({
    id: "capture_rate",
    label: "Capture rate",
    unit: "rate",
    counted_by: "payments",
    numerator: "Captured volume",
    denominator: "Authorized volume",
    notes: "Value-based. Authorization does not guarantee capture.",
  }),
  first_attempt_auth_rate: d({
    id: "first_attempt_auth_rate",
    label: "First-attempt authorization",
    unit: "rate",
    counted_by: "payments",
    numerator: "Payments whose first attempt was authorized (incl. after customer authentication)",
    denominator: "Payments with a first attempt",
  }),
  first_attempt_auth_rate_requests: d({
    id: "first_attempt_auth_rate_requests",
    label: "First-attempt authorization (per request)",
    unit: "rate",
    counted_by: "payments",
    numerator: "Payments whose first attempt was authorized",
    denominator: "All payment requests",
  }),
  eventual_auth_rate: d({
    id: "eventual_auth_rate",
    label: "Eventual authorization",
    unit: "rate",
    counted_by: "payments",
    numerator: "Payments with any authorized attempt",
    denominator: "Eligible requests (all requests minus no eligible route / expired credential)",
    notes: "No-healthy-route payments stay in the denominator: they were eligible but not served.",
  }),
  attempt_approval_rate: d({
    id: "attempt_approval_rate",
    label: "Attempt approval",
    unit: "rate",
    counted_by: "attempts",
    numerator: "Authorized attempts",
    denominator: "Submitted attempts (excludes intent-only and rejected-not-executed)",
  }),
  retry_recovery_rate: d({
    id: "retry_recovery_rate",
    label: "Retry recovery",
    unit: "rate",
    counted_by: "payments",
    numerator: "Payments authorized on the retry attempt",
    denominator: "Payments with a retry attempt",
  }),
  recovered_volume: d({
    id: "recovered_volume",
    label: "Recovered volume",
    unit: "money",
    counted_by: "payments",
    numerator: "Amount of payments authorized on the retry attempt",
    denominator: null,
    notes: "Not guaranteed incremental sales.",
  }),
  pending_payments: d({
    id: "pending_payments",
    label: "Pending",
    unit: "count",
    counted_by: "payments",
    numerator: "Payments in unknown, requires_action, routing or authorizing",
    denominator: null,
    notes: "Shown separately, never counted as failures.",
  }),
  duplicate_auth_rate: d({
    id: "duplicate_auth_rate",
    label: "Duplicate authorizations",
    unit: "rate",
    counted_by: "payments",
    numerator: "Payments with more than one authorized attempt",
    denominator: "Payment requests",
    notes: "Must be 0.",
  }),
  estimated_fees: d({
    id: "estimated_fees",
    label: "Processing fees (estimated)",
    unit: "money",
    counted_by: "attempts",
    numerator: "Pre-call fee estimates of all submitted attempts, successful and failed",
    denominator: null,
    notes:
      "Estimates under the configured pricing book; actual fees arrive with reconciliation (M12).",
    modeled: true,
  }),
  effective_fee_rate: d({
    id: "effective_fee_rate",
    label: "Effective fee rate",
    unit: "rate",
    counted_by: "attempts",
    numerator: "Estimated fees",
    denominator: "Captured volume",
    modeled: true,
    notes:
      "Spec definition: fees on declined, failed and uncaptured attempts are carried by captured volume, so this exceeds the per-attempt price. Synthetic pricing book (cross-border and FX fees included).",
  }),
  fee_variance: d({
    id: "fee_variance",
    label: "Fee variance",
    unit: "money",
    counted_by: "attempts",
    numerator: "Actual minus estimated fees, over attempts with an actual fee",
    denominator: null,
    notes: "Unavailable until actual fees exist (M12).",
  }),
  technical_error_rate: d({
    id: "technical_error_rate",
    label: "Technical error rate",
    unit: "rate",
    counted_by: "attempts",
    numerator: "Attempts that failed with a technical failure class",
    denominator: "Submitted attempts",
  }),
  unknown_outcome_rate: d({
    id: "unknown_outcome_rate",
    label: "Unknown-outcome rate",
    unit: "rate",
    counted_by: "payments",
    numerator: "Payments that entered unknown (lost response or timeout), resolved or not",
    denominator: "Payments with a submitted attempt",
    notes: "Unknown is verified on the original provider, never failed over.",
  }),
  processor_latency: d({
    id: "processor_latency",
    label: "Processor response latency",
    unit: "ms",
    counted_by: "attempts",
    numerator: "P50 / P95 / P99 of simulated attempt latency (nearest rank)",
    denominator: null,
  }),
  completion_latency: d({
    id: "completion_latency",
    label: "Overall completion latency",
    unit: "ms",
    counted_by: "payments",
    numerator: "P50 / P95 / P99 of time from creation to first outcome (incl. retries)",
    denominator: null,
  }),
  contribution: d({
    id: "contribution",
    label: "Merchant contribution",
    unit: "money",
    counted_by: "payments",
    numerator: "Captured volume × contribution margin − estimated fees",
    denominator: null,
    notes: "Modeled losses not supported. Fees are estimates.",
    modeled: true,
  }),
  incremental_contribution: d({
    id: "incremental_contribution",
    label: "Incremental contribution vs baseline",
    unit: "money",
    counted_by: "payments",
    numerator: "Contribution difference against a comparable baseline strategy",
    denominator: null,
    notes:
      "Only from a completed controlled experiment (paired arm − baseline per seed, per 1,000 requests); never computed from observational traffic.",
  }),
} as const satisfies Record<string, MetricDefinition>;

export type MetricId = keyof typeof METRICS;
