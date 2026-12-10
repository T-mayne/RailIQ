import { convertMinor, type FxSnapshot } from "../money/fx.ts";
import type { CurrencyCode } from "../money/currency.ts";
import { evaluateEligibility, type Exclusion } from "../eligibility/engine.ts";
import type { CapabilityRegistry } from "../eligibility/registry.ts";
import {
  predictApproval,
  type ApprovalEstimate,
  type EstimatorModel,
} from "../estimation/hierarchical.ts";
import type { ProviderId } from "../payments/types.ts";
import { resolveAgreement, type PricingBook } from "../pricing/agreements.ts";
import { estimateFee, expectedContribution, type FeeEstimate } from "../pricing/fees.ts";
import type { CredentialRow } from "../store/types.ts";

/**
 * Routing evaluation (spec §12 steps 1–3): eligibility first, then — for eligible candidates
 * only — predicted approval with evidence, fee breakdown and expected contribution.
 * Nothing here calls a provider. Strategy selection is separate (M3/M4: static preference;
 * M5: the five strategies).
 */
export interface Candidate {
  processor_id: ProviderId;
  account_id: string;
  estimate: ApprovalEstimate;
  fee: FeeEstimate;
  expected_contribution_minor: number;
  expected_contribution_reporting_minor: number;
  gross_margin_minor: number;
}

export interface RoutingEvaluation {
  candidates: Candidate[];
  excluded: Array<
    Exclusion | { processor_id: ProviderId; account_id: string; reason: "no_pricing_agreement" }
  >;
  amount_usd_minor: number;
  versions: { registry: string; pricing_book: string; model: string; fx_snapshot: string };
  margin_bps: number;
}

export interface EvaluationDeps {
  registry: CapabilityRegistry;
  pricing: PricingBook;
  fx: FxSnapshot;
  model: EstimatorModel;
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
  const excluded: RoutingEvaluation["excluded"] = [...elig.excluded];
  const candidates: Candidate[] = [];
  for (const e of elig.eligible) {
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
      fx_snapshot: deps.fx.id,
    },
    margin_bps: input.margin_bps,
  };
}

function convertSigned(amount: number, from: CurrencyCode, fx: FxSnapshot): number {
  const v = convertMinor(Math.abs(amount), from, "USD", fx);
  return amount < 0 ? -v : v;
}

/** M3/M4 policy: first eligible candidate in the merchant's preference order. */
export function selectStaticPreference(evaluation: RoutingEvaluation, preference: ProviderId[]) {
  const ordered = [...evaluation.candidates].sort(
    (a, b) => preference.indexOf(a.processor_id) - preference.indexOf(b.processor_id),
  );
  return {
    strategy: "static_preference" as const,
    selected: ordered[0] ?? null,
    tie_break_rule: "merchant_preference_order",
    selection_propensity: ordered.length ? 1 : 0,
  };
}
