import { convertMinor, type FxSnapshot } from "../money/fx.ts";
import type { CurrencyCode } from "../money/currency.ts";
import { evaluateEligibility, type Exclusion } from "../eligibility/engine.ts";
import type { CapabilityRegistry } from "../eligibility/registry.ts";
import {
  predictApproval,
  type ApprovalEstimate,
  type EstimatorModel,
} from "../estimation/hierarchical.ts";
import {
  emptyLatencyModel,
  predictLatency,
  type LatencyEstimate,
  type LatencyModel,
} from "../estimation/latency.ts";
import type { ProviderId } from "../payments/types.ts";
import { resolveAgreement, type PricingBook } from "../pricing/agreements.ts";
import { estimateFee, expectedContribution, type FeeEstimate } from "../pricing/fees.ts";
import type { CredentialRow } from "../store/types.ts";

/**
 * Routing evaluation (spec §12 steps 1–3): eligibility first, then — for eligible candidates
 * only — predicted approval and latency with evidence, fee breakdown and expected
 * contribution. Nothing here calls a provider; strategies live in strategies.ts.
 *
 * Retry evaluation (M5) passes `exclude` (routes already tried). Its expected contribution
 * counts only the incremental opportunity: the first attempt's fee is sunk and not repeated.
 */
export interface Candidate {
  processor_id: ProviderId;
  account_id: string;
  estimate: ApprovalEstimate;
  latency: LatencyEstimate;
  fee: FeeEstimate;
  expected_contribution_minor: number;
  expected_contribution_reporting_minor: number;
  gross_margin_minor: number;
}

export type RouteExclusion =
  | Exclusion
  | {
      processor_id: ProviderId;
      account_id: string;
      reason: "no_pricing_agreement" | "already_attempted";
    };

export interface RoutingEvaluation {
  candidates: Candidate[];
  excluded: RouteExclusion[];
  amount_usd_minor: number;
  versions: {
    registry: string;
    pricing_book: string;
    model: string;
    latency_model: string;
    fx_snapshot: string;
  };
  margin_bps: number;
}

export interface EvaluationDeps {
  registry: CapabilityRegistry;
  pricing: PricingBook;
  fx: FxSnapshot;
  model: EstimatorModel;
  /** Latency medians for the lowest_latency objective; defaults to a documented constant. */
  latency?: LatencyModel;
  healthAllows?: (p: ProviderId) => boolean;
}

export function evaluateRoutes(
  input: {
    merchant_id: string;
    amount_minor: number;
    currency: CurrencyCode;
    at: string;
    credential: CredentialRow;
    allowed: ProviderId[];
    margin_bps: number;
    /** Processors already tried for this payment. */
    exclude?: ProviderId[];
  },
  deps: EvaluationDeps,
): RoutingEvaluation {
  const elig = evaluateEligibility(
    {
      merchant_id: input.merchant_id,
      amount_minor: input.amount_minor,
      currency: input.currency,
      channel: "ecommerce",
      capture_method: "manual",
      credential: input.credential,
      allowed: input.allowed,
    },
    { registry: deps.registry, fx: deps.fx, healthAllows: deps.healthAllows },
  );
  const excluded: RouteExclusion[] = [...elig.excluded];
  const candidates: Candidate[] = [];
  const latencyModel = deps.latency ?? emptyLatencyModel();
  for (const e of elig.eligible) {
    if (input.exclude?.includes(e.processor_id)) {
      excluded.push({
        processor_id: e.processor_id,
        account_id: e.account_id,
        reason: "already_attempted",
      });
      continue;
    }
    const agreement = resolveAgreement(deps.pricing, e.account_id, input.at);
    if (!agreement) {
      excluded.push({
        processor_id: e.processor_id,
        account_id: e.account_id,
        reason: "no_pricing_agreement",
      });
      continue;
    }
    const account = deps.registry.accounts.find((a) => a.account_id === e.account_id)!;
    const fee = estimateFee(
      {
        amount_minor: input.amount_minor,
        currency: input.currency,
        issuer_country: input.credential.issuer_country,
      },
      account,
      agreement,
      deps.pricing,
      deps.fx,
    );
    const estimate = predictApproval(deps.model, input.credential, e.processor_id);
    const c = expectedContribution({
      amount_minor: input.amount_minor,
      margin_bps: input.margin_bps,
      probability: estimate.probability,
      success_fee_minor: fee.success_fee_minor,
      failed_fee_minor: fee.failed_fee_minor,
    });
    candidates.push({
      processor_id: e.processor_id,
      account_id: e.account_id,
      estimate,
      latency: predictLatency(latencyModel, input.credential, e.processor_id),
      fee,
      expected_contribution_minor: c.expected_contribution_minor,
      expected_contribution_reporting_minor: convertSigned(
        c.expected_contribution_minor,
        input.currency,
        deps.fx,
      ),
      gross_margin_minor: c.gross_margin_minor,
    });
  }
  return {
    candidates,
    excluded,
    amount_usd_minor: elig.amount_usd_minor,
    versions: {
      registry: deps.registry.version,
      pricing_book: deps.pricing.book_version,
      model: deps.model.model_version,
      latency_model: latencyModel.model_version,
      fx_snapshot: deps.fx.id,
    },
    margin_bps: input.margin_bps,
  };
}

function convertSigned(amount: number, from: CurrencyCode, fx: FxSnapshot): number {
  const v = convertMinor(Math.abs(amount), from, "USD", fx);
  return amount < 0 ? -v : v;
}
