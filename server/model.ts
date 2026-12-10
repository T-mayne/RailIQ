import "server-only";
import { join } from "node:path";
import { NOVACOMMERCE_V1 } from "../lib/config/merchant.ts";
import type { EstimatorModel } from "../lib/estimation/hierarchical.ts";
import type { LatencyModel } from "../lib/estimation/latency.ts";
import {
  DEFAULT_LATENCY_PATH,
  DEFAULT_MODEL_PATH,
  loadLatencyFile,
  loadModelFile,
} from "../lib/estimation/model-file.ts";

/**
 * The approval model produced by `npm run bootstrap && npm run train`. Without it the server
 * still runs, using the merchant's no-history fallback probability (visible in evidence).
 */
export function loadApprovalModel(): EstimatorModel {
  return loadModelFile(
    join(/* turbopackIgnore: true */ process.cwd(), DEFAULT_MODEL_PATH),
    NOVACOMMERCE_V1.no_history_approval_probability!,
  );
}

export function loadLatencyModel(): LatencyModel {
  return loadLatencyFile(join(/* turbopackIgnore: true */ process.cwd(), DEFAULT_LATENCY_PATH));
}
