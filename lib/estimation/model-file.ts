import { existsSync, readFileSync } from "node:fs";
import { emptyModel, type EstimatorModel } from "./hierarchical.ts";
import { emptyLatencyModel, type LatencyModel } from "./latency.ts";

/** Default location written by `npm run train`. */
export const DEFAULT_MODEL_PATH = "data/generated/bootstrap/model.json";
export const DEFAULT_LATENCY_PATH = "data/generated/bootstrap/latency-model.json";

/** Load a trained model, or an empty one (no-history fallback) when the file is absent. */
export function loadModelFile(path: string, merchantFallback: number): EstimatorModel {
  if (!existsSync(path)) return emptyModel(merchantFallback);
  const m = JSON.parse(readFileSync(path, "utf8")) as EstimatorModel;
  if (m.estimator !== "hierarchical_beta_binomial.v1" || typeof m.model_version !== "string") {
    throw new Error(`${path} is not a hierarchical_beta_binomial.v1 model`);
  }
  return m;
}

/** Load the latency medians, or the documented default when absent. */
export function loadLatencyFile(path: string): LatencyModel {
  if (!existsSync(path)) return emptyLatencyModel();
  const m = JSON.parse(readFileSync(path, "utf8")) as LatencyModel;
  if (m.estimator !== "median_latency.v1")
    throw new Error(`${path} is not a median_latency.v1 model`);
  return m;
}
