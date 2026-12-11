import { fmtPct, fmtUsdMinor } from "../_lib/format.ts";

/** API shapes used by the experiments pages (the server owns the data; these are views). */
export interface PairedDifference {
  per_seed: number[];
  n: number;
  mean: number;
  sd: number | null;
  ci95: [number, number] | null;
  excludes_zero: boolean | null;
}
export interface Comparison {
  arm_id: string;
  metric: string;
  diff: PairedDifference;
}
export interface ArmRow {
  arm_id: string;
  seed: number;
  label: string;
  population_sha256: string;
  metrics: Record<string, unknown> & {
    traffic_share?: Record<string, number>;
  };
  wall_ms: number;
}
export interface ArmSpec {
  arm_id: string;
  label: string;
  strategy: string;
  retry_budget: number;
  breaker: boolean;
  estimator: string;
  pricing_book?: string;
}
export interface ExperimentDetail {
  experiment_id: string;
  experiment_key: string;
  kind: "reference" | "lab";
  title: string;
  status: "running" | "completed" | "failed" | "cancelled";
  definition: {
    question: string;
    scenario_id: string;
    pricing_book: string;
    population: { size: number; start: string; days: number };
    seeds: number[];
    arms: ArmSpec[];
    baseline_arm: string;
    caveats: string[];
  };
  manifest: Record<string, unknown>;
  comparisons: Comparison[];
  error: string | null;
  created_by: string;
  created_at: string;
  completed_at: string | null;
  progress: { done: number; total: number | null } | null;
  arms: ArmRow[];
}
export interface ExperimentSummary {
  experiment_id: string;
  experiment_key: string;
  kind: "reference" | "lab";
  title: string;
  status: ExperimentDetail["status"];
  scenario_id: string;
  size: number;
  seeds: number[];
  arms: string[];
  baseline_arm: string;
  created_by: string;
  created_at: string;
  completed_at: string | null;
  error: string | null;
}

export const STATUS_BADGE: Record<ExperimentDetail["status"], string> = {
  running: "info",
  completed: "ok",
  failed: "err",
  cancelled: "warn",
};

/** How each compared metric is shown: label, value formatter, difference formatter. */
export const METRICS: Record<
  string,
  { label: string; value: (x: number) => string; diff: (x: number) => string }
> = {
  request_auth_rate: {
    label: "Requests authorized",
    value: (x) => fmtPct(x, 2),
    diff: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(2)} pp`,
  },
  first_attempt_auth_rate: {
    label: "First-attempt authorization",
    value: (x) => fmtPct(x, 2),
    diff: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(2)} pp`,
  },
  eventual_auth_rate: {
    label: "Eventual authorization",
    value: (x) => fmtPct(x, 2),
    diff: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(2)} pp`,
  },
  contribution_per_1000_requests: {
    label: "Contribution per 1,000 requests",
    value: (x) => fmtUsdMinor(Math.round(x)),
    diff: (x) => `${x >= 0 ? "+" : "−"}${fmtUsdMinor(Math.round(Math.abs(x)))}`,
  },
  captured_volume: {
    label: "Captured volume",
    value: (x) => fmtUsdMinor(Math.round(x)),
    diff: (x) => `${x >= 0 ? "+" : "−"}${fmtUsdMinor(Math.round(Math.abs(x)))}`,
  },
  estimated_fees: {
    label: "Estimated fees",
    value: (x) => fmtUsdMinor(Math.round(x)),
    diff: (x) => `${x >= 0 ? "+" : "−"}${fmtUsdMinor(Math.round(Math.abs(x)))}`,
  },
  effective_fee_rate: {
    label: "Effective fee rate",
    value: (x) => fmtPct(x, 2),
    diff: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(2)} pp`,
  },
  unknown_outcome_rate: {
    label: "Unknown outcomes",
    value: (x) => fmtPct(x, 3),
    diff: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(3)} pp`,
  },
  latency_p50_ms: {
    label: "Processor latency P50",
    value: (x) => `${x.toFixed(0)} ms`,
    diff: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(0)} ms`,
  },
  true_duplicate_requests: {
    label: "True duplicate authorizations (evaluator)",
    value: (x) => x.toFixed(1),
    diff: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`,
  },
};

export const mean = (xs: number[]) =>
  xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;

/** Mean over seeds of one metric for one arm (null when no seed has a value). */
export function armMean(arms: ArmRow[], armId: string, metric: string): number | null {
  return mean(
    arms
      .filter((a) => a.arm_id === armId)
      .map((a) => a.metrics[metric])
      .filter((x): x is number => typeof x === "number"),
  );
}
