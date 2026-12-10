import { NOVACOMMERCE_V1 } from "../config/merchant.ts";
import { ExperimentDefinition, type ArmSpec } from "./definition.ts";

/**
 * Reference experiments for spec §18 A–F (M8a). Written BEFORE any result exists; questions and
 * caveats are fixed here so results cannot be reframed afterwards. Sizes follow the approved
 * plan (A at 100k × 3 seeds, the rest 20–30k × 3 seeds) after measuring runner throughput
 * (≈ 35 s per 100k-payment arm on the development machine).
 */
const COMMON = {
  version: "experiment.v1" as const,
  seeds: [1, 2, 3],
  margin_bps: NOVACOMMERCE_V1.contribution_margin_bps,
  capture_share: 0.9,
  authentication_completion: 0.8,
};

const arm = (
  arm_id: string,
  label: string,
  strategy: ArmSpec["strategy"],
  extra: Partial<ArmSpec> = {},
): ArmSpec => ({
  arm_id,
  label,
  strategy,
  retry_budget: 1,
  breaker: true,
  estimator: "smoothed",
  naive_resubmit: false,
  ...extra,
});

export const REFERENCE_EXPERIMENTS: Record<string, ExperimentDefinition> = {
  a_baseline: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "a_baseline",
    title: "A. Baseline strategy comparison",
    question:
      "Under normal conditions, how do the five routing strategies compare on authorization, fees and contribution, with the same retry policy and breakers?",
    scenario_id: "normal",
    pricing_book: "v1",
    population: { size: 100_000, start: "2026-11-02T00:00:00.000Z", days: 7 },
    baseline_arm: "static_failover",
    arms: [
      arm("static_failover", "Static primary + basic failover", "static_failover"),
      arm("round_robin", "Round robin", "round_robin"),
      arm("least_cost", "Least cost", "least_cost"),
      arm("highest_approval", "Highest predicted approval", "highest_approval"),
      arm("expected_contribution", "Expected contribution", "expected_contribution"),
      arm(
        "static_no_failover",
        "Static primary, no failover (reported separately)",
        "static_primary",
        {
          retry_budget: 0,
        },
      ),
    ],
    caveats: [
      "The approval estimator was trained on October bootstrap data from the same synthetic world, so predicted-approval strategies have an informational advantage that a real deployment would have to earn.",
      "Processor approval differences and fees are invented magnitudes; a ranking here says nothing about real processors.",
      "Contribution uses a 30% margin on captured volume; with a different margin the ranking between least cost and approval-seeking strategies can change.",
    ],
  }),

  b_outage: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "b_outage",
    title: "B. Processor outage (PSP A, two hours)",
    question:
      "During a full PSP A outage, what do failover and circuit breakers recover compared with no failover, and at what cost in failed attempts and latency?",
    scenario_id: "psp_a_outage",
    pricing_book: "v1",
    population: { size: 20_000, start: "2026-11-12T00:00:00.000Z", days: 1 },
    baseline_arm: "no_failover",
    arms: [
      arm("no_failover", "Static primary, no failover, no breaker", "static_primary", {
        retry_budget: 0,
        breaker: false,
      }),
      arm("failover_only", "Static + failover, no breaker", "static_failover", { breaker: false }),
      arm("failover_breaker", "Static + failover + breaker", "static_failover"),
      arm("ec_breaker", "Expected contribution + breaker", "expected_contribution"),
    ],
    focus: {
      label: "Outage window 14:00–16:00 UTC",
      from: "2026-11-12T14:00:00.000Z",
      to: "2026-11-12T16:00:00.000Z",
    },
    caveats: [
      "The outage is total and starts instantly; real incidents degrade gradually, which breakers detect later.",
      "Expected contribution already prefers other processors for much traffic, so its gain is partly avoidance rather than recovery.",
    ],
  }),

  b_correlated: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "b_correlated",
    title: "B2. All-provider incident (30 minutes)",
    question:
      "When every processor fails at once, does failover help at all, and how many payments are left unknown or failed?",
    scenario_id: "correlated_outage",
    pricing_book: "v1",
    population: { size: 20_000, start: "2026-11-22T00:00:00.000Z", days: 1 },
    baseline_arm: "no_failover",
    arms: [
      arm("no_failover", "Static primary, no failover, no breaker", "static_primary", {
        retry_budget: 0,
        breaker: false,
      }),
      arm("failover_breaker", "Static + failover + breaker", "static_failover"),
      arm("ec_breaker", "Expected contribution + breaker", "expected_contribution"),
    ],
    focus: {
      label: "Incident window 03:00–03:30 UTC",
      from: "2026-11-22T03:00:00.000Z",
      to: "2026-11-22T03:30:00.000Z",
    },
    caveats: [
      "Expected finding: no routing strategy can recover an all-provider incident; this experiment exists so that a negative result is recorded.",
    ],
  }),

  b_regional: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "b_regional",
    title: "B3. Regional degradation (PSP A, UK)",
    question:
      "When PSP A degrades for UK traffic only, do breakers isolate the region without moving healthy traffic?",
    scenario_id: "psp_a_uk_degradation",
    pricing_book: "v1",
    population: { size: 20_000, start: "2026-11-18T00:00:00.000Z", days: 1 },
    baseline_arm: "failover_only",
    arms: [
      arm("failover_only", "Static + failover, no breaker", "static_failover", { breaker: false }),
      arm("failover_breaker", "Static + failover + breaker", "static_failover"),
    ],
    focus: { label: "UK issuers", country: "GB" },
    caveats: [
      "Breaker scopes are per region; a country-level fault inside a region dilutes the signal.",
    ],
  }),

  c_pricing: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "c_pricing",
    title: "C. Pricing change (PSP B 2.5% → 2.9% on 2026-11-20)",
    question:
      "When PSP B raises its fee mid-period, how do route choices and contribution change for cost-aware strategies?",
    scenario_id: "normal",
    pricing_book: "v1",
    population: { size: 20_000, start: "2026-11-19T00:00:00.000Z", days: 2 },
    baseline_arm: "ec_old_pricing",
    arms: [
      arm("ec_old_pricing", "Expected contribution, old pricing", "expected_contribution"),
      arm("ec_new_pricing", "Expected contribution, PSP B increase", "expected_contribution", {
        pricing_book: "b_increase",
      }),
      arm("lc_old_pricing", "Least cost, old pricing", "least_cost"),
      arm("lc_new_pricing", "Least cost, PSP B increase", "least_cost", {
        pricing_book: "b_increase",
      }),
    ],
    focus: { label: "After the change (from 2026-11-20)", from: "2026-11-20T00:00:00.000Z" },
    caveats: [
      "Both books are hypothetical. Comparing arms with different pricing measures the effect of the fee change, not of a strategy.",
    ],
  }),

  d_drift: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "d_drift",
    title: "D. Performance drift (UK Mastercard, frozen estimates)",
    question:
      "When PSP B gets worse and PSP A better for UK Mastercard from 2026-11-15, how much does a router with frozen October estimates lose?",
    scenario_id: "uk_mastercard_drift",
    pricing_book: "v1",
    population: { size: 30_000, start: "2026-11-08T00:00:00.000Z", days: 20 },
    baseline_arm: "static_failover",
    arms: [
      arm("static_failover", "Static primary + failover", "static_failover"),
      arm("ec_frozen", "Expected contribution, frozen estimates", "expected_contribution"),
      arm("ha_frozen", "Highest approval, frozen estimates", "highest_approval"),
    ],
    focus: {
      label: "UK Mastercard after the drift",
      country: "GB",
      network: "mastercard",
      from: "2026-11-15T00:00:00.000Z",
    },
    caveats: [
      "No adaptive arm: rolling estimates and controlled exploration arrive in M10. This run measures the cost of NOT adapting.",
      "The drift magnitude (−8 pp for B, +4 pp for A) is an invented assumption.",
    ],
  }),

  d_reverse_drift: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "d_reverse_drift",
    title: "D2. Reverse drift (PSP B improves)",
    question:
      "When the preferred route gets slightly better instead of worse, does the frozen estimator lose anything?",
    scenario_id: "uk_mastercard_reverse_drift",
    pricing_book: "v1",
    population: { size: 30_000, start: "2026-11-08T00:00:00.000Z", days: 20 },
    baseline_arm: "static_failover",
    arms: [
      arm("static_failover", "Static primary + failover", "static_failover"),
      arm("ec_frozen", "Expected contribution, frozen estimates", "expected_contribution"),
    ],
    focus: {
      label: "UK Mastercard after the change",
      country: "GB",
      network: "mastercard",
      from: "2026-11-15T00:00:00.000Z",
    },
    caveats: [
      "A control case: adaptation should not be needed here, so no gain is the expected result.",
    ],
  }),

  e_retry: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "e_retry",
    title: "E. Retry policy (PSP A degraded in the UK)",
    question:
      "Compared with no retry, what does RailIQ's single safe retry recover, and what does a naive resubmit-everything comparator cost in extra attempts, fees and duplicate authorizations?",
    scenario_id: "psp_a_uk_degradation",
    pricing_book: "v1",
    population: { size: 20_000, start: "2026-11-18T00:00:00.000Z", days: 1 },
    baseline_arm: "no_retry",
    arms: [
      arm("no_retry", "No retry", "static_failover", { retry_budget: 0 }),
      arm("safe_retry", "One safe retry (confirmed technical failure only)", "static_failover"),
      arm(
        "naive_resubmit",
        "Naive: resubmit every failure and unknown (simulated only)",
        "static_failover",
        {
          retry_budget: 0,
          naive_resubmit: true,
        },
      ),
    ],
    focus: { label: "UK issuers", country: "GB" },
    caveats: [
      "The naive comparator is deliberately unsafe and exists only inside the experiment runner.",
      "A resubmission shares the original's issuer condition but draws fresh route outcomes (ADR-041); real issuers may decline repeated attempts more often.",
    ],
  }),

  f_sparse: ExperimentDefinition.parse({
    ...COMMON,
    experiment_key: "f_sparse",
    title: "F. Estimation method (smoothed vs raw averages vs no model)",
    question:
      "Does hierarchical smoothing beat raw per-segment averages and a no-history fallback when many segments have little data?",
    scenario_id: "normal",
    pricing_book: "v1",
    population: { size: 20_000, start: "2026-11-02T00:00:00.000Z", days: 7 },
    baseline_arm: "ec_smoothed",
    arms: [
      arm("ec_smoothed", "Expected contribution, smoothed estimates", "expected_contribution"),
      arm("ec_raw", "Expected contribution, raw averages", "expected_contribution", {
        estimator: "raw",
      }),
      arm(
        "ec_none",
        "Expected contribution, no model (fallback probability)",
        "expected_contribution",
        {
          estimator: "none",
        },
      ),
      arm("ha_raw", "Highest approval, raw averages", "highest_approval", { estimator: "raw" }),
    ],
    caveats: [
      "The machine-learning arm arrives in M9.",
      "With no model every route has the same probability, so expected contribution reduces to least cost: a legitimate result if it wins.",
    ],
  }),
};
