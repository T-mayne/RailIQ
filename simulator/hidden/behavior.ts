import type { CurrencyCode } from "../../lib/money/currency.ts";
import type { CardNetwork, CountryCode, ProviderId } from "../../lib/payments/types.ts";

/**
 * HIDDEN simulator parameters (Section 06). Server-only, evaluator-only.
 *
 * RailIQ's router, predictors and training features must never import this module.
 * The ESLint boundary rule forbids lib/ -> simulator/ imports, and a unit test checks it.
 *
 * All values are invented for a fictional world. PSP A/B/C are fictional processors and
 * these numbers say nothing about any real provider's performance or pricing.
 */

export interface ProviderBehavior {
  provider_id: ProviderId;
  /** P(approve | submitted, no technical failure) for segments not in the matrix. */
  base_approval: number;
  technical_error_rate: number;
  latency_median_ms: number;
  latency_sigma: number; // log-normal shape
  latency_outlier_rate: number;
  latency_outlier_multiplier: [number, number];
  /** RailIQ-side request timeout as seen by this adapter. */
  timeout_ms: number;
  /** Probability the provider processes the request but the response never arrives. */
  lost_response_rate: number;
  /** Probability the request never reaches the provider (nothing is recorded). */
  lost_request_rate: number;
  /** Global capability of the simulated provider (not merchant-account enablement). */
  supported_currencies: CurrencyCode[];
  supported_networks: CardNetwork[];
}

export const PROVIDER_BEHAVIOR_V1: Record<ProviderId, ProviderBehavior> = {
  psp_a: {
    provider_id: "psp_a",
    base_approval: 0.94,
    technical_error_rate: 0.002,
    latency_median_ms: 240,
    latency_sigma: 0.3,
    latency_outlier_rate: 0.005,
    latency_outlier_multiplier: [4, 15],
    timeout_ms: 3000,
    lost_response_rate: 0.0005,
    lost_request_rate: 0.0002,
    supported_currencies: ["USD", "GBP", "EUR", "BRL"],
    supported_networks: ["visa", "mastercard", "amex"],
  },
  psp_b: {
    provider_id: "psp_b",
    base_approval: 0.93,
    technical_error_rate: 0.003,
    latency_median_ms: 310,
    latency_sigma: 0.3,
    latency_outlier_rate: 0.005,
    latency_outlier_multiplier: [4, 15],
    timeout_ms: 3000,
    lost_response_rate: 0.0005,
    lost_request_rate: 0.0002,
    supported_currencies: ["USD", "GBP", "EUR", "BRL", "INR"],
    supported_networks: ["visa", "mastercard", "amex"],
  },
  psp_c: {
    provider_id: "psp_c",
    base_approval: 0.92,
    technical_error_rate: 0.004,
    latency_median_ms: 190,
    latency_sigma: 0.3,
    latency_outlier_rate: 0.005,
    latency_outlier_multiplier: [4, 15],
    timeout_ms: 3000,
    lost_response_rate: 0.0005,
    lost_request_rate: 0.0002,
    supported_currencies: ["USD", "GBP", "EUR"],
    supported_networks: ["visa", "mastercard"],
  },
};

/**
 * Hidden segment matrix: P(approve | submitted, no technical failure) for (country, network),
 * columns A / B / C. Section 06 values. Segments not listed fall back to base_approval.
 */
export const SEGMENT_MATRIX_V1: Partial<
  Record<`${CountryCode}:${CardNetwork}`, Record<ProviderId, number>>
> = {
  "US:visa": { psp_a: 0.97, psp_b: 0.94, psp_c: 0.95 },
  "GB:mastercard": { psp_a: 0.93, psp_b: 0.97, psp_c: 0.91 },
  "DE:visa": { psp_a: 0.92, psp_b: 0.96, psp_c: 0.93 },
  "BR:mastercard": { psp_a: 0.9, psp_b: 0.95, psp_c: 0.91 },
  "IN:visa": { psp_a: 0.89, psp_b: 0.94, psp_c: 0.88 },
  "GH:mastercard": { psp_a: 0.91, psp_b: 0.9, psp_c: 0.94 },
};

/**
 * Conditional probability model (documented in docs/SIMULATION_SPEC.md §4):
 *
 *   target_i = segment rate for provider i (matrix or base), then adjusted
 *   q        = SHARED_DECLINE_FRACTION * (1 - max_i target_i)        // shared issuer condition
 *   p_i      = target_i / (1 - q)                                    // route-specific approval
 *
 * so that P(approve on i) = (1 - q) * p_i = target_i — no double counting.
 * The shared condition is drawn once per payment and persists across providers/attempts.
 */
export const SHARED_DECLINE_FRACTION = 0.6;

export const SHARED_CONDITION_MIX = {
  insufficient_funds: 45,
  suspected_fraud: 15,
  issuer_retry_prohibited: 15,
  invalid_credentials: 10,
  unclassified_decline: 15,
} as const;

export const RAW_CODES: Record<keyof typeof SHARED_CONDITION_MIX, string> = {
  insufficient_funds: "51_insufficient_funds",
  suspected_fraud: "59_suspected_fraud",
  issuer_retry_prohibited: "R1_do_not_try_again",
  invalid_credentials: "14_invalid_account",
  unclassified_decline: "05_do_not_honor",
};

/** Persistent per-credential latent condition: card blocked at issuer. */
export const BLOCKED_CREDENTIAL_RATE = 0.003;

/** Issuer-level probability that strong customer authentication is demanded (capable cards). */
export const AUTH_REQUIRED_RATE: Record<CountryCode, number> = {
  US: 0.01,
  GB: 0.08,
  DE: 0.1,
  BR: 0.02,
  IN: 0.06,
  GH: 0.01,
};
export const AUTH_SUCCESS_RATE = 0.9;

/** Amount and funding adjustments (additive, before bounding). */
export function amountAdjustment(amountUsdMinor: number): number {
  if (amountUsdMinor >= 50_000) return -0.03;
  if (amountUsdMinor >= 25_000) return -0.01;
  return 0;
}
export const FUNDING_ADJUSTMENT = { credit: 0, debit: 0.002, prepaid: -0.04 } as const;
/** Max absolute issuer-specific effect per (issuer, provider). */
export const ISSUER_EFFECT_MAX = 0.02;

export const PROBABILITY_FLOOR = 0.01;
export const PROBABILITY_CEILING = 0.995;

export const clampProbability = (p: number) =>
  Math.min(PROBABILITY_CEILING, Math.max(PROBABILITY_FLOOR, p));
