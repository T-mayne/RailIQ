import { createHash } from "node:crypto";
import { z } from "zod";
import { STRATEGIES } from "../routing/strategies.ts";

/**
 * Experiment definitions (spec §18, M8). A definition fixes everything an experiment depends
 * on except software and model versions, which are recorded in the manifest at run time. Its
 * hash identifies it: the same definition + seed + software + model must reproduce the same
 * population and the same metrics (tested).
 *
 * Arms differ ONLY in the routing configuration below. Population, scenario, pricing, clock,
 * seeds and follow-up behaviour (authentication completion, capture share) are shared.
 */
export const ArmSpec = z
  .object({
    arm_id: z.string().regex(/^[a-z0-9_]+$/),
    label: z.string().min(1).max(80),
    strategy: z.enum(STRATEGIES),
    /** V1 policy retry budget: one safe retry after a confirmed technical failure. */
    retry_budget: z.union([z.literal(0), z.literal(1)]),
    /** Circuit breakers on (health exclusions) or off. */
    breaker: z.boolean(),
    /**
     * Approval estimator: the trained hierarchical model, raw averages (no smoothing), or none
     * (no history: every route gets the merchant fallback probability).
     */
    estimator: z.enum(["smoothed", "raw", "none"]).default("smoothed"),
    /** Overrides the experiment's pricing book for this arm (experiment C). */
    pricing_book: z.enum(["v1", "b_increase"]).optional(),
    /**
     * SIMULATED-ONLY comparator (experiment E): the "merchant" resubmits every failed or unknown
     * payment once as a NEW payment. Unsafe by design (it can authorize twice). It exists only
     * inside the experiment runner; no API, policy or console path can enable it.
     */
    naive_resubmit: z.boolean().default(false),
  })
  .strict();
export type ArmSpec = z.infer<typeof ArmSpec>;

export const ExperimentDefinition = z
  .object({
    experiment_key: z.string().regex(/^[a-z0-9_]+$/),
    version: z.literal("experiment.v1"),
    title: z.string().min(1).max(120),
    question: z.string().min(1).max(500),
    /** Scenario id from the simulator's library (resolved by the runner, never by lib). */
    scenario_id: z.string(),
    pricing_book: z.enum(["v1", "b_increase"]),
    population: z
      .object({
        size: z.number().int().min(10).max(200_000),
        start: z.iso.datetime(),
        days: z.number().int().min(1).max(30),
      })
      .strict(),
    seeds: z.array(z.number().int().min(0)).min(1).max(10),
    arms: z.array(ArmSpec).min(2).max(8),
    baseline_arm: z.string(),
    margin_bps: z.number().int().min(0).max(10_000),
    capture_share: z.number().min(0).max(1),
    authentication_completion: z.number().min(0).max(1),
    /** Optional segment reported separately (e.g. UK Mastercard after the drift starts). */
    focus: z
      .object({
        label: z.string().min(1).max(80),
        country: z.string().length(2).optional(),
        network: z.string().optional(),
        from: z.iso.datetime().optional(),
        to: z.iso.datetime().optional(),
      })
      .strict()
      .optional(),
    /** What could make this experiment's result look better or worse than it is. */
    caveats: z.array(z.string()).default([]),
  })
  .strict()
  .superRefine((d, ctx) => {
    const ids = d.arms.map((a) => a.arm_id);
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: "custom", message: "duplicate arm_id" });
    if (!ids.includes(d.baseline_arm))
      ctx.addIssue({ code: "custom", message: "baseline_arm must name an arm" });
    if (new Set(d.seeds).size !== d.seeds.length)
      ctx.addIssue({ code: "custom", message: "duplicate seed" });
  });
export type ExperimentDefinition = z.infer<typeof ExperimentDefinition>;

/** Canonical JSON: object keys sorted recursively, so the hash ignores key order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

export function definitionHash(d: ExperimentDefinition): string {
  return createHash("sha256").update(canonicalJson(d)).digest("hex");
}

/**
 * Population identity: depends only on size, window and seed, so two experiments with the same
 * population share payment ids and therefore the same hidden outcomes (ADR-041).
 */
export function populationKey(d: ExperimentDefinition): string {
  return createHash("sha256").update(canonicalJson(d.population)).digest("hex").slice(0, 8);
}

/** Experiment id: key + first 12 hex of the definition hash (a changed definition = new id). */
export const experimentIdFor = (d: ExperimentDefinition) =>
  `exp_${d.experiment_key}_${definitionHash(d).slice(0, 12)}`;
