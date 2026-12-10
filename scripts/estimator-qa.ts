/**
 * Estimator QA (M4). EVALUATOR-ONLY: compares RailIQ's approval estimates (learned from October
 * observations) with the simulator's hidden November targets. RailIQ never does this.
 *
 *   npm run qa:estimator   # needs `npm run bootstrap && npm run train` first
 *   -> docs/reports/ESTIMATOR_QA_M4.md + estimator-qa-m4.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { evaluateEligibility } from "../lib/eligibility/engine.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import { predictApproval, type EstimatorModel } from "../lib/estimation/hierarchical.ts";
import { isIssuerDecided } from "../lib/estimation/observations.ts";
import { HiddenWorld } from "../simulator/hidden/world.ts";
import { LOCAL_WORLD, localWorldPopulation } from "../simulator/runtime/local-world.ts";
import { SCENARIOS } from "../simulator/scenarios/library.ts";
import { loadObservations } from "./train-estimator.ts";

const model = JSON.parse(
  readFileSync("data/generated/bootstrap/model.json", "utf8"),
) as EstimatorModel;
const tuning = JSON.parse(readFileSync("data/generated/bootstrap/tuning.json", "utf8")) as {
  best: { prior_strength: number; min_n: number; log_loss: number; n: number };
  results: Array<{ prior_strength: number; min_n: number; log_loss: number }>;
};
const boot = JSON.parse(readFileSync("data/generated/bootstrap/metadata.json", "utf8")) as Record<
  string,
  unknown
>;
const pop = localWorldPopulation();
const creds = new Map(pop.credentials.map((c) => [c.credential_id, c]));
const world = new HiddenWorld(SCENARIOS.normal, LOCAL_WORLD.fx, pop.credentials);

// Naive baseline for comparison: one approval rate per PSP, no segmentation.
const obs = loadObservations().filter(
  (o) => o.created_at < model.trained_as_of && isIssuerDecided(o),
);
const pspRate: Record<string, number> = {};
for (const psp of ["psp_a", "psp_b", "psp_c"]) {
  const xs = obs.filter((o) => o.processor_id === psp);
  pspRate[psp] = xs.filter((o) => o.label === "approved").length / xs.length;
}

const seg = new Map<string, { n: number; pred: number; target: number; naive: number }>();
const levels: Record<string, number> = {};
let absErr = 0,
  absErrNaive = 0,
  n = 0,
  rankAgree = 0,
  rankTotal = 0;
for (const p of pop.requests) {
  const c = creds.get(p.credential_id)!;
  const elig = evaluateEligibility(
    {
      merchant_id: p.merchant_id,
      amount_minor: p.amount_minor,
      currency: p.currency,
      channel: "ecommerce",
      capture_method: "manual",
      credential: c,
      allowed: ["psp_a", "psp_b", "psp_c"],
    },
    { registry: CAPABILITY_REGISTRY_V1, fx: LOCAL_WORLD.fx },
  );
  const scored = elig.eligible.map(({ processor_id }) => {
    const est = predictApproval(model, c, processor_id);
    const target = world.targetApproval(
      c,
      processor_id,
      p.amount_minor,
      p.currency,
      new Date(p.created_at),
    );
    levels[est.fallback_level] = (levels[est.fallback_level] ?? 0) + 1;
    absErr += Math.abs(est.probability - target);
    absErrNaive += Math.abs(pspRate[processor_id]! - target);
    n++;
    const key = `${c.issuer_country}:${c.card_network}:${processor_id}`;
    const s = seg.get(key) ?? { n: 0, pred: 0, target: 0, naive: 0 };
    s.n++;
    s.pred += est.probability;
    s.target += target;
    s.naive += pspRate[processor_id]!;
    seg.set(key, s);
    return { processor_id, p: est.probability, target };
  });
  if (scored.length > 1) {
    rankTotal++;
    const byPred = [...scored].sort((a, b) => b.p - a.p)[0]!.processor_id;
    const byTarget = [...scored].sort((a, b) => b.target - a.target)[0]!.processor_id;
    if (byPred === byTarget) rankAgree++;
  }
}
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const segments = [...seg.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([k, s]) => ({
    segment: k,
    n: s.n,
    predicted: r4(s.pred / s.n),
    hidden_target: r4(s.target / s.n),
    naive_psp_rate: r4(s.naive / s.n),
    error_pp: r4(((s.pred - s.target) / s.n) * 100),
  }));
const result = {
  generated_by: "scripts/estimator-qa.ts",
  evaluator_only: true,
  model_version: model.model_version,
  params: model.params,
  trained_as_of: model.trained_as_of,
  training_observations: model.training_observations,
  excluded_from_target: model.excluded_by_label,
  bootstrap: {
    observations: boot.observations,
    labels: boot.labels,
    sha256: boot.observations_sha256,
    all_three_eligible: boot.all_three_eligible,
  },
  tuning: { best: tuning.best, grid_size: tuning.results.length },
  november_candidate_scores: n,
  fallback_levels_used: levels,
  mean_abs_error_pp: { model: r4((absErr / n) * 100), naive_psp_rate: r4((absErrNaive / n) * 100) },
  top_choice_matches_hidden_best: {
    agree: rankAgree,
    total: rankTotal,
    rate: r4(rankAgree / rankTotal),
  },
  segments,
};
writeFileSync("docs/reports/estimator-qa-m4.json", JSON.stringify(result, null, 2) + "\n");

const md: string[] = [
  "# Estimator QA — Milestone 4",
  "",
  "> Generated by `npm run qa:estimator`. **Evaluator-only**: compares RailIQ's approval estimates (learned from October bootstrap observations) with the simulator's hidden November targets, which RailIQ never reads. Synthetic world; not a benchmark of any real provider. Re-run the script rather than editing.",
  "",
  `Model \`${model.model_version}\` · k = ${model.params.prior_strength}, min_n = ${model.params.min_n} · trained on ${model.training_observations.toLocaleString("en-US")} issuer-decided October observations (as of ${model.trained_as_of}) · bootstrap SHA-256 \`${String(boot.observations_sha256).slice(0, 16)}…\``,
  "",
  "## Tuning (time-based hold-out: train 1–24 Oct, score 25–31 Oct)",
  "",
  "| k | min_n | hold-out log-loss |",
  "| --- | --- | --- |",
  ...[...tuning.results]
    .sort((a, b) => a.log_loss - b.log_loss)
    .slice(0, 8)
    .map((r) => `| ${r.prior_strength} | ${r.min_n} | ${r.log_loss.toFixed(5)} |`),
  `| … | | ${tuning.results.length} combinations in total; worst ${Math.max(...tuning.results.map((r) => r.log_loss)).toFixed(5)} |`,
  "",
  "## Accuracy against hidden November targets (every eligible candidate of all 100,000 November requests)",
  "",
  `- Candidate scores: ${n.toLocaleString("en-US")}; fallback levels used: ${Object.entries(levels)
    .map(([k, v]) => `${k} ${v.toLocaleString("en-US")}`)
    .join(", ")}`,
  `- Mean absolute error: **${result.mean_abs_error_pp.model} pp** (model) vs ${result.mean_abs_error_pp.naive_psp_rate} pp (naive one-rate-per-PSP baseline)`,
  `- Highest-estimate processor equals hidden-best processor: **${rankAgree.toLocaleString("en-US")} / ${rankTotal.toLocaleString("en-US")} (${(result.top_choice_matches_hidden_best.rate * 100).toFixed(1)}%)** of multi-candidate payments`,
  "",
  "| Segment (country:network:PSP) | n | predicted | hidden target | naive PSP rate | error (pp) |",
  "| --- | --- | --- | --- | --- | --- |",
  ...segments.map(
    (s) =>
      `| ${s.segment} | ${s.n} | ${(s.predicted * 100).toFixed(1)}% | ${(s.hidden_target * 100).toFixed(1)}% | ${(s.naive_psp_rate * 100).toFixed(1)}% | ${s.error_pp >= 0 ? "+" : ""}${s.error_pp.toFixed(2)} |`,
  ),
  "",
];
writeFileSync("docs/reports/ESTIMATOR_QA_M4.md", md.join("\n"));
console.log(
  JSON.stringify(
    {
      mean_abs_error_pp: result.mean_abs_error_pp,
      top_choice: result.top_choice_matches_hidden_best,
      levels,
    },
    null,
    2,
  ),
);
