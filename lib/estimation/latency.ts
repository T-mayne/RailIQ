import { createHash } from "node:crypto";
import type { ProviderId } from "../payments/types.ts";
import { REGION_OF, type DecisionFeatures, type RoutingObservation } from "./observations.ts";

/**
 * Latency estimator for the `lowest_latency` demo objective (M5). Predicts the median
 * authorization latency per region+PSP from RailIQ's own logged observations, falling back to
 * the PSP median, then a documented default. Medians (not means) because latency is skewed.
 */
export interface LatencyModel {
  model_version: string;
  estimator: "median_latency.v1";
  trained_as_of: string;
  min_n: number;
  default_ms: number;
  /** key ("region|psp" or "psp") -> [median_ms, n] */
  medians: Record<string, [number, number]>;
}

export interface LatencyEstimate {
  p50_ms: number;
  n: number;
  fallback_level: "region" | "psp" | "default";
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};

export function trainLatency(
  observations: RoutingObservation[],
  asOf: string,
  minN = 30,
  defaultMs = 400,
): LatencyModel {
  const groups = new Map<string, number[]>();
  for (const o of observations) {
    if (o.created_at >= asOf || o.latency_ms === null) continue;
    for (const key of [`${o.region}|${o.processor_id}`, o.processor_id]) {
      const g = groups.get(key) ?? [];
      g.push(o.latency_ms);
      groups.set(key, g);
    }
  }
  const medians: LatencyModel["medians"] = {};
  for (const [k, xs] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    medians[k] = [median(xs), xs.length];
  }
  const model_version = `lat_${createHash("sha256").update(JSON.stringify({ asOf, minN, defaultMs, medians })).digest("hex").slice(0, 12)}`;
  return {
    model_version,
    estimator: "median_latency.v1",
    trained_as_of: asOf,
    min_n: minN,
    default_ms: defaultMs,
    medians,
  };
}

export function emptyLatencyModel(defaultMs = 400): LatencyModel {
  return trainLatency([], "1970-01-01T00:00:00.000Z", 30, defaultMs);
}

export function predictLatency(
  m: LatencyModel,
  f: Pick<DecisionFeatures, "issuer_country">,
  psp: ProviderId,
): LatencyEstimate {
  const region = m.medians[`${REGION_OF[f.issuer_country]}|${psp}`];
  if (region && region[1] >= m.min_n)
    return { p50_ms: region[0], n: region[1], fallback_level: "region" };
  const p = m.medians[psp];
  if (p && p[1] >= m.min_n) return { p50_ms: p[0], n: p[1], fallback_level: "psp" };
  return { p50_ms: m.default_ms, n: 0, fallback_level: "default" };
}
