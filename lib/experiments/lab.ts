import { z } from "zod";
import { NOVACOMMERCE_V1 } from "../config/merchant.ts";
import { STRATEGIES } from "../routing/strategies.ts";
import { REFERENCE_EXPERIMENTS } from "./catalog.ts";
import { ExperimentDefinition, type ArmSpec } from "./definition.ts";

/**
 * M8b experiment lab: what an analyst may run from the console or API. Deliberately bounded
 * (spec §18/§22): small populations, at most 3 seeds and 4 arms, scenarios from the reference
 * library only, and no unsafe comparators (naive resubmission stays CLI-only).
 */
export const LAB_LIMITS = {
  min_size: 200,
  max_size: 5_000,
  max_seeds: 3,
  min_arms: 2,
  max_arms: 4,
  /** Lab runs a workspace may START per rolling hour. */
  max_starts_per_hour: 10,
} as const;

/**
 * Lab scenarios and their simulated time window: the same window the reference experiment for
 * that scenario uses, so the scenario's incident actually falls inside the population.
 */
export const LAB_SCENARIOS: Record<string, { label: string; start: string; days: number }> =
  (() => {
    const out: Record<string, { label: string; start: string; days: number }> = {};
    for (const d of Object.values(REFERENCE_EXPERIMENTS))
      out[d.scenario_id] ??= {
        label: d.title.replace(/^[A-Z]\d?\.\s*/, ""),
        start: d.population.start,
        days: d.population.days,
      };
    return out;
  })();

export const LabArm = z
  .object({
    strategy: z.enum(STRATEGIES),
    retry_budget: z.union([z.literal(0), z.literal(1)]).default(1),
    breaker: z.boolean().default(true),
    estimator: z.enum(["smoothed", "raw", "none"]).default("smoothed"),
    /** Experiment-only fee change: PSP B 2.5% → 2.9% from 2026-11-20. */
    pricing_book: z.enum(["v1", "b_increase"]).default("v1"),
  })
  .strict();
export type LabArm = z.infer<typeof LabArm>;

export const LabRequest = z
  .object({
    scenario_id: z.string().refine((s) => s in LAB_SCENARIOS, "unknown scenario"),
    size: z.number().int().min(LAB_LIMITS.min_size).max(LAB_LIMITS.max_size),
    seeds: z
      .array(z.number().int().min(1).max(1_000))
      .min(1)
      .max(LAB_LIMITS.max_seeds)
      .refine((s) => new Set(s).size === s.length, "seeds must be distinct"),
    arms: z.array(LabArm).min(LAB_LIMITS.min_arms).max(LAB_LIMITS.max_arms),
    /** Index into `arms` of the baseline (default: the first arm). */
    baseline: z.number().int().min(0).default(0),
    title: z.string().trim().min(1).max(120).optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.baseline >= r.arms.length)
      ctx.addIssue({
        code: "custom",
        path: ["baseline"],
        message: "baseline must be one of the arms",
      });
    const ids = r.arms.map(armIdOf);
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: "custom", path: ["arms"], message: "arms must differ from each other" });
  });
export type LabRequest = z.infer<typeof LabRequest>;

const SHORT: Record<(typeof STRATEGIES)[number], string> = {
  static_primary: "sp",
  static_failover: "sf",
  round_robin: "rr",
  least_cost: "lc",
  highest_approval: "ha",
  lowest_latency: "ll",
  expected_contribution: "ec",
};

/** Deterministic arm id from its settings, e.g. `ec_r1_b1_smoothed_v1`. */
export function armIdOf(a: LabArm): string {
  return `${SHORT[a.strategy]}_r${a.retry_budget}_b${a.breaker ? 1 : 0}_${a.estimator}_${a.pricing_book}`;
}

const armLabel = (a: LabArm) =>
  [
    a.strategy.replaceAll("_", " "),
    a.retry_budget ? "safe retry" : "no retry",
    a.breaker ? "breaker" : "no breaker",
    a.estimator === "smoothed" ? null : `${a.estimator} estimator`,
    a.pricing_book === "b_increase" ? "new PSP B price" : null,
  ]
    .filter(Boolean)
    .join(", ");

export const LAB_CAVEATS = [
  "Lab run: bounded size; with at most 3 seeds, intervals are wide and 'not distinguishable from 0' means not shown, not absent.",
  "Simulated processors and invented magnitudes; results describe RailIQ in its synthetic world only.",
  "The approval estimator was trained on the same synthetic world's October data.",
];

/** Build the full, validated experiment definition for a lab request. */
export function labDefinition(input: unknown): ExperimentDefinition {
  const r = LabRequest.parse(input);
  const sc = LAB_SCENARIOS[r.scenario_id]!;
  const arms: ArmSpec[] = r.arms.map((a) => ({
    arm_id: armIdOf(a),
    label: armLabel(a),
    strategy: a.strategy,
    retry_budget: a.retry_budget,
    breaker: a.breaker,
    estimator: a.estimator,
    pricing_book: a.pricing_book,
    naive_resubmit: false,
  }));
  return ExperimentDefinition.parse({
    version: "experiment.v1",
    experiment_key: `lab_${r.scenario_id}`,
    title: r.title ?? `Lab: ${sc.label}`,
    question: `Lab comparison of ${arms.length} arms under ${sc.label} against ${arms[r.baseline]!.label}.`,
    scenario_id: r.scenario_id,
    pricing_book: "v1",
    population: { size: r.size, start: sc.start, days: sc.days },
    seeds: r.seeds,
    arms,
    baseline_arm: arms[r.baseline]!.arm_id,
    margin_bps: NOVACOMMERCE_V1.contribution_margin_bps,
    capture_share: 0.9,
    authentication_completion: 0.8,
    caveats: LAB_CAVEATS,
  });
}
