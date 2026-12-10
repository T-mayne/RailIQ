import { createHash } from "node:crypto";
import type { ProviderId } from "../payments/types.ts";
import {
  isIssuerDecided,
  REGION_OF,
  type DecisionFeatures,
  type RoutingObservation,
} from "./observations.ts";

/**
 * Hierarchical beta-binomial approval estimator (spec §10, EST-03/04).
 *
 * Target: P(approved | submitted eligible first attempt on processor i), learned ONLY from
 * logged RailIQ observations with an issuer decision (approved / issuer_declined). Technical,
 * capability, requires_action and unresolved attempts are excluded from the target and
 * reported separately — never silently dropped from conversion denominators elsewhere.
 *
 * Levels, most specific first:
 *   issuer+country+network+funding+PSP → country+network+PSP → region+PSP → PSP → merchant fallback
 * Each level is smoothed toward its parent: p̂ = (s + k·p_parent)/(n + k).
 * The reported level is the most specific one with n ≥ min_n; with no history at all the
 * merchant-approved fallback probability is returned (n = 0).
 */
export const LEVELS = ["issuer", "country_network", "region", "psp"] as const;
export type Level = (typeof LEVELS)[number];
export type FallbackLevel = Level | "merchant_fallback";

export interface EstimatorParams {
  /** Prior strength k (pseudo-observations borrowed from the parent level). */
  prior_strength: number;
  /** Minimum issuer-decided observations for a level to be reported. */
  min_n: number;
  /** Merchant-approved probability when no history exists. */
  merchant_fallback_probability: number;
}

export interface EstimatorModel {
  model_version: string;
  estimator: "hierarchical_beta_binomial.v1";
  params: EstimatorParams;
  trained_as_of: string;
  window: { from: string | null; to: string | null };
  training_observations: number;
  excluded_by_label: Record<string, number>;
  /** level -> key -> [successes, trials] */
  counts: Record<Level, Record<string, [number, number]>>;
  data_sha256: string;
}

export interface ApprovalEstimate {
  probability: number;
  successes: number;
  trials: number;
  fallback_level: FallbackLevel;
  /** Approximate 90% interval (normal approximation to the level's beta posterior). */
  interval_90: [number, number];
  window: { from: string | null; to: string | null };
  model_version: string;
}

export function levelKey(level: Level, f: DecisionFeatures, psp: ProviderId): string {
  switch (level) {
    case "issuer":
      return `${f.issuer_id}|${f.issuer_country}|${f.card_network}|${f.funding_type}|${psp}`;
    case "country_network":
      return `${f.issuer_country}|${f.card_network}|${psp}`;
    case "region":
      return `${REGION_OF[f.issuer_country]}|${psp}`;
    case "psp":
      return psp;
  }
}

/** Train on observations strictly before `asOf` (no look-ahead). */
export function trainEstimator(
  observations: RoutingObservation[],
  params: EstimatorParams,
  asOf: string,
): EstimatorModel {
  const counts = Object.fromEntries(LEVELS.map((l) => [l, {}])) as EstimatorModel["counts"];
  const excluded: Record<string, number> = {};
  let n = 0;
  let from: string | null = null;
  let to: string | null = null;
  const used: string[] = [];
  for (const o of observations) {
    if (o.created_at >= asOf) {
      excluded.after_as_of = (excluded.after_as_of ?? 0) + 1;
      continue;
    }
    if (!isIssuerDecided(o)) {
      excluded[o.label] = (excluded[o.label] ?? 0) + 1;
      continue;
    }
    n++;
    used.push(o.observation_id);
    if (from === null || o.created_at < from) from = o.created_at;
    if (to === null || o.created_at > to) to = o.created_at;
    for (const level of LEVELS) {
      const key = levelKey(level, o, o.processor_id);
      const c = (counts[level][key] ??= [0, 0]);
      c[0] += o.label === "approved" ? 1 : 0;
      c[1] += 1;
    }
  }
  const data_sha256 = createHash("sha256").update(used.sort().join("\n")).digest("hex");
  const model_version = `hbb_${createHash("sha256").update(JSON.stringify({ params, asOf, data_sha256 })).digest("hex").slice(0, 12)}`;
  return {
    model_version,
    estimator: "hierarchical_beta_binomial.v1",
    params,
    trained_as_of: asOf,
    window: { from, to },
    training_observations: n,
    excluded_by_label: excluded,
    counts,
    data_sha256,
  };
}

export function predictApproval(
  model: EstimatorModel,
  f: DecisionFeatures,
  psp: ProviderId,
): ApprovalEstimate {
  const { prior_strength: k, min_n, merchant_fallback_probability: p0 } = model.params;
  // Smooth from the broadest level down; remember each level's posterior.
  let parent = p0;
  const chain: Array<{ level: Level; s: number; n: number; p: number; a: number; b: number }> = [];
  for (const level of [...LEVELS].reverse()) {
    const [s, n] = model.counts[level][levelKey(level, f, psp)] ?? [0, 0];
    const a = s + k * parent;
    const b = n - s + k * (1 - parent);
    const p = n > 0 ? a / (a + b) : parent;
    chain.push({ level, s, n, p, a, b });
    parent = p;
  }
  const chosen = [...chain].reverse().find((c) => c.n >= min_n);
  if (!chosen) {
    return {
      probability: p0,
      successes: 0,
      trials: 0,
      fallback_level: "merchant_fallback",
      interval_90: [p0, p0],
      window: model.window,
      model_version: model.model_version,
    };
  }
  const { a, b } = chosen;
  const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  return {
    probability: chosen.p,
    successes: chosen.s,
    trials: chosen.n,
    fallback_level: chosen.level,
    interval_90: [clamp(chosen.p - 1.645 * sd), clamp(chosen.p + 1.645 * sd)],
    window: model.window,
    model_version: model.model_version,
  };
}

/** Mean binary log-loss on issuer-decided observations. */
export function logLoss(
  model: EstimatorModel,
  holdout: RoutingObservation[],
): { log_loss: number; n: number } {
  let sum = 0;
  let n = 0;
  for (const o of holdout) {
    if (!isIssuerDecided(o)) continue;
    const p = Math.min(
      1 - 1e-6,
      Math.max(1e-6, predictApproval(model, o, o.processor_id).probability),
    );
    sum += o.label === "approved" ? -Math.log(p) : -Math.log(1 - p);
    n++;
  }
  return { log_loss: n ? sum / n : NaN, n };
}

export const DEFAULT_GRID = {
  prior_strength: [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000],
  min_n: [1, 10, 30, 100],
};

/**
 * Choose k and min_n by log-loss on a time-based hold-out: train on [.., holdoutFrom),
 * score on [holdoutFrom, asOf). Ties → smaller k, then smaller min_n (deterministic).
 */
export function tuneEstimator(
  observations: RoutingObservation[],
  holdoutFrom: string,
  asOf: string,
  merchantFallback: number,
  grid = DEFAULT_GRID,
) {
  const holdout = observations.filter((o) => o.created_at >= holdoutFrom && o.created_at < asOf);
  const results: Array<{ prior_strength: number; min_n: number; log_loss: number; n: number }> = [];
  for (const prior_strength of grid.prior_strength) {
    for (const min_n of grid.min_n) {
      const model = trainEstimator(
        observations,
        { prior_strength, min_n, merchant_fallback_probability: merchantFallback },
        holdoutFrom,
      );
      results.push({ prior_strength, min_n, ...logLoss(model, holdout) });
    }
  }
  const best = [...results].sort(
    (x, y) => x.log_loss - y.log_loss || x.prior_strength - y.prior_strength || x.min_n - y.min_n,
  )[0]!;
  return { best, results, holdout_from: holdoutFrom, as_of: asOf };
}

/** A model with no observations: every prediction is the merchant-approved fallback. */
export function emptyModel(
  merchantFallback: number,
  asOf = "1970-01-01T00:00:00.000Z",
): EstimatorModel {
  return trainEstimator(
    [],
    { prior_strength: 1, min_n: 1, merchant_fallback_probability: merchantFallback },
    asOf,
  );
}
