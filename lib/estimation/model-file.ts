import { existsSync, readFileSync } from "node:fs";
import { emptyModel, type EstimatorModel } from "./hierarchical.ts";

/** Default location written by `npm run train`. */
export const DEFAULT_MODEL_PATH = "data/generated/bootstrap/model.json";

/** Load a trained model, or an empty one (no-history fallback) when the file is absent. */
export function loadModelFile(path: string, merchantFallback: number): EstimatorModel {
  if (!existsSync(path)) return emptyModel(merchantFallback);
  const m = JSON.parse(readFileSync(path, "utf8")) as EstimatorModel;
  if (m.estimator !== "hierarchical_beta_binomial.v1" || typeof m.model_version !== "string") {
    throw new Error(`${path} is not a hierarchical_beta_binomial.v1 model`);
  }
  return m;
}
