/**
 * Tune and train the approval estimator from the bootstrap observations (M4).
 *
 *   npm run train    # reads data/generated/bootstrap/observations.jsonl -> model.json + tuning.json
 *
 * Tuning: train on 1–24 October, choose k and min_n by log-loss on 25–31 October (time-based
 * hold-out). Final model: same parameters, trained on all of October, as of 2026-11-01, so it
 * never sees the November evaluation period.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { NOVACOMMERCE_V1 } from "../lib/config/merchant.ts";
import { trainEstimator, tuneEstimator } from "../lib/estimation/hierarchical.ts";
import { trainLatency } from "../lib/estimation/latency.ts";
import type { RoutingObservation } from "../lib/estimation/observations.ts";

export const TRAINING = {
  holdout_from: "2026-10-25T00:00:00.000Z",
  as_of: "2026-11-01T00:00:00.000Z",
} as const;

export function loadObservations(
  path = "data/generated/bootstrap/observations.jsonl",
): RoutingObservation[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as RoutingObservation);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const obs = loadObservations();
  const fallback = NOVACOMMERCE_V1.no_history_approval_probability!;
  const tuning = tuneEstimator(obs, TRAINING.holdout_from, TRAINING.as_of, fallback);
  const model = trainEstimator(
    obs,
    {
      prior_strength: tuning.best.prior_strength,
      min_n: tuning.best.min_n,
      merchant_fallback_probability: fallback,
    },
    TRAINING.as_of,
  );
  writeFileSync("data/generated/bootstrap/tuning.json", JSON.stringify(tuning, null, 2) + "\n");
  writeFileSync("data/generated/bootstrap/model.json", JSON.stringify(model) + "\n");
  const latency = trainLatency(obs, TRAINING.as_of);
  writeFileSync(
    "data/generated/bootstrap/latency-model.json",
    JSON.stringify(latency, null, 2) + "\n",
  );
  console.log(
    JSON.stringify(
      {
        best: tuning.best,
        holdout_n: tuning.best.n,
        model_version: model.model_version,
        training_observations: model.training_observations,
        excluded_by_label: model.excluded_by_label,
        window: model.window,
        top5: [...tuning.results].sort((a, b) => a.log_loss - b.log_loss).slice(0, 5),
        worst: [...tuning.results].sort((a, b) => b.log_loss - a.log_loss)[0],
      },
      null,
      2,
    ),
  );
}
