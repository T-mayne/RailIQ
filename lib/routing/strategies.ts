import type { ProviderId } from "../payments/types.ts";
import { rngFor } from "../random/seeded.ts";
import type { Candidate, RoutingEvaluation } from "./candidates.ts";

/**
 * Routing strategies (spec §11 step 11, ROUTE-01…03). Pure selection over candidates that
 * already passed eligibility and were scored; nothing here can re-admit an excluded route.
 * Each strategy optimizes ONE stated objective — no weighted sums of dollars, ms and
 * probabilities. Ties are broken by one fixed chain (ROUTING_ENGINE §5) and the rule that
 * actually decided is recorded.
 */
export const STRATEGIES = [
  "static_primary",
  "static_failover",
  "round_robin",
  "least_cost",
  "highest_approval",
  "lowest_latency",
  "expected_contribution",
] as const;
export type Strategy = (typeof STRATEGIES)[number];

/** Static strategies follow merchant preference; failover differs only in retry budget. */
export const isStatic = (s: Strategy) => s === "static_primary" || s === "static_failover";

export interface Selection {
  strategy: Strategy;
  selected: Candidate | null;
  /** Candidates in final rank order (index 0 = selected). */
  ranking: ProviderId[];
  /** What separated the winner from the runner-up. */
  tie_break_rule:
    | "single_candidate"
    | "no_candidates"
    | "merchant_preference_order"
    | "round_robin_hash"
    | "primary_objective"
    | "tie:expected_contribution"
    | "tie:probability"
    | "tie:fee"
    | "tie:merchant_preference"
    | "tie:provider_id";
  /** Probability that this strategy would select the chosen route for this payment. */
  selection_propensity: number;
}

type Cmp = (a: Candidate, b: Candidate) => number;

function chain(preference: ProviderId[]): Array<[Selection["tie_break_rule"], Cmp]> {
  const pref = (p: ProviderId) => {
    const i = preference.indexOf(p);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [
    [
      "tie:expected_contribution",
      (a, b) => b.expected_contribution_minor - a.expected_contribution_minor,
    ],
    ["tie:probability", (a, b) => b.estimate.probability - a.estimate.probability],
    ["tie:fee", (a, b) => a.fee.success_fee_minor - b.fee.success_fee_minor],
    ["tie:merchant_preference", (a, b) => pref(a.processor_id) - pref(b.processor_id)],
    [
      "tie:provider_id",
      (a, b) => (a.processor_id < b.processor_id ? -1 : a.processor_id > b.processor_id ? 1 : 0),
    ],
  ];
}

const PRIMARY: Partial<Record<Strategy, Cmp>> = {
  least_cost: (a, b) => a.fee.success_fee_minor - b.fee.success_fee_minor,
  highest_approval: (a, b) => b.estimate.probability - a.estimate.probability,
  lowest_latency: (a, b) => a.latency.p50_ms - b.latency.p50_ms,
  expected_contribution: (a, b) => b.expected_contribution_minor - a.expected_contribution_minor,
};

export function selectRoute(
  evaluation: RoutingEvaluation,
  strategy: Strategy,
  ctx: { preference: ProviderId[]; payment_id: string },
): Selection {
  const cands = evaluation.candidates;
  if (cands.length === 0) {
    return {
      strategy,
      selected: null,
      ranking: [],
      tie_break_rule: "no_candidates",
      selection_propensity: 0,
    };
  }
  const ties = chain(ctx.preference);

  if (isStatic(strategy) || strategy === "round_robin") {
    // Base order: merchant preference (then provider id) — deterministic.
    const ordered = [...cands].sort((a, b) => ties[3]![1](a, b) || ties[4]![1](a, b));
    if (strategy === "round_robin") {
      // Stateless: a seeded hash of the payment id picks uniformly among eligible routes.
      const i = rngFor("round_robin.v1", ctx.payment_id).int(0, ordered.length - 1);
      const ranking = [...ordered.slice(i), ...ordered.slice(0, i)];
      return {
        strategy,
        selected: ranking[0]!,
        ranking: ranking.map((c) => c.processor_id),
        tie_break_rule: ordered.length === 1 ? "single_candidate" : "round_robin_hash",
        selection_propensity: 1 / ordered.length,
      };
    }
    return {
      strategy,
      selected: ordered[0]!,
      ranking: ordered.map((c) => c.processor_id),
      tie_break_rule: ordered.length === 1 ? "single_candidate" : "merchant_preference_order",
      selection_propensity: 1,
    };
  }

  const primary = PRIMARY[strategy]!;
  const comparators: Array<[Selection["tie_break_rule"], Cmp]> = [
    ["primary_objective", primary],
    ...ties,
  ];
  const ordered = [...cands].sort((a, b) => {
    for (const [, f] of comparators) {
      const d = f(a, b);
      if (d !== 0) return d;
    }
    return 0;
  });
  let rule: Selection["tie_break_rule"] = "single_candidate";
  if (ordered.length > 1) {
    const [w, r] = [ordered[0]!, ordered[1]!];
    rule = comparators.find(([, f]) => f(w, r) !== 0)?.[0] ?? "tie:provider_id";
  }
  return {
    strategy,
    selected: ordered[0]!,
    ranking: ordered.map((c) => c.processor_id),
    tie_break_rule: rule,
    selection_propensity: 1,
  };
}
