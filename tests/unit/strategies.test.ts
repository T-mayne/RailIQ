import { describe, expect, it } from "vitest";
import type { ApprovalEstimate } from "../../lib/estimation/hierarchical.ts";
import { emptyLatencyModel, predictLatency, trainLatency } from "../../lib/estimation/latency.ts";
import type { RoutingObservation } from "../../lib/estimation/observations.ts";
import type { ProviderId } from "../../lib/payments/types.ts";
import type { FeeEstimate } from "../../lib/pricing/fees.ts";
import type { Candidate, RoutingEvaluation } from "../../lib/routing/candidates.ts";
import { selectRoute, STRATEGIES } from "../../lib/routing/strategies.ts";

function cand(
  id: ProviderId,
  p: number,
  fee: number,
  contribution: number,
  latency = 300,
): Candidate {
  return {
    processor_id: id,
    account_id: `acct_nova_${id}`,
    estimate: {
      probability: p,
      successes: 0,
      trials: 0,
      fallback_level: "psp",
      interval_90: [p, p],
      window: { from: null, to: null },
      model_version: "m",
    } as ApprovalEstimate,
    latency: { p50_ms: latency, n: 100, fallback_level: "region" },
    fee: { success_fee_minor: fee, failed_fee_minor: 0, currency: "USD" } as FeeEstimate,
    expected_contribution_minor: contribution,
    expected_contribution_reporting_minor: contribution,
    gross_margin_minor: 3000,
  };
}
const evalOf = (...c: Candidate[]): RoutingEvaluation => ({
  candidates: c,
  excluded: [],
  amount_usd_minor: 10_000,
  versions: { registry: "r", pricing_book: "p", model: "m", latency_model: "l", fx_snapshot: "f" },
  margin_bps: 3000,
});
const pref: ProviderId[] = ["psp_a", "psp_b", "psp_c"];
const pick = (e: RoutingEvaluation, s: (typeof STRATEGIES)[number], payment_id = "pay_1") =>
  selectRoute(e, s, { preference: pref, payment_id });

// Routing-engine fixture: A .93/$3.20/2492 · B .97/$2.80/2638 · C .91/$2.50/2503; C fastest.
const spec = evalOf(
  cand("psp_a", 0.93, 320, 2492, 300),
  cand("psp_b", 0.97, 280, 2638, 320),
  cand("psp_c", 0.91, 250, 2503, 180),
);

describe("routing strategies", () => {
  it("spec fixture: contribution → B, cost → C, approval → B, latency → C, static → A", () => {
    expect(pick(spec, "expected_contribution")).toMatchObject({
      selected: { processor_id: "psp_b" },
      tie_break_rule: "primary_objective",
      ranking: ["psp_b", "psp_c", "psp_a"],
    });
    expect(pick(spec, "least_cost").selected?.processor_id).toBe("psp_c");
    expect(pick(spec, "highest_approval").selected?.processor_id).toBe("psp_b");
    expect(pick(spec, "lowest_latency").selected?.processor_id).toBe("psp_c");
    expect(pick(spec, "static_primary")).toMatchObject({
      selected: { processor_id: "psp_a" },
      tie_break_rule: "merchant_preference_order",
      selection_propensity: 1,
    });
    expect(pick(spec, "static_failover").selected?.processor_id).toBe("psp_a");
  });

  it("breaks ties with the fixed chain and records the deciding rule", () => {
    // Same fee: least_cost tie → higher contribution.
    expect(
      pick(evalOf(cand("psp_a", 0.9, 250, 2400), cand("psp_c", 0.9, 250, 2500)), "least_cost"),
    ).toMatchObject({
      selected: { processor_id: "psp_c" },
      tie_break_rule: "tie:expected_contribution",
    });
    // Same contribution → higher probability.
    expect(
      pick(
        evalOf(cand("psp_a", 0.9, 250, 2500), cand("psp_b", 0.95, 280, 2500)),
        "expected_contribution",
      ),
    ).toMatchObject({ selected: { processor_id: "psp_b" }, tie_break_rule: "tie:probability" });
    // Same contribution and p → lower fee.
    expect(
      pick(
        evalOf(cand("psp_a", 0.9, 300, 2500), cand("psp_b", 0.9, 280, 2500)),
        "expected_contribution",
      ),
    ).toMatchObject({ selected: { processor_id: "psp_b" }, tie_break_rule: "tie:fee" });
    // Identical economics → merchant preference (B before C).
    expect(
      pick(
        evalOf(cand("psp_c", 0.9, 280, 2500), cand("psp_b", 0.9, 280, 2500)),
        "expected_contribution",
      ),
    ).toMatchObject({
      selected: { processor_id: "psp_b" },
      tie_break_rule: "tie:merchant_preference",
    });
    // Not in the preference list at all → provider id.
    const noPref = selectRoute(
      evalOf(cand("psp_c", 0.9, 280, 2500), cand("psp_b", 0.9, 280, 2500)),
      "expected_contribution",
      { preference: [], payment_id: "p" },
    );
    expect(noPref).toMatchObject({
      selected: { processor_id: "psp_b" },
      tie_break_rule: "tie:provider_id",
    });
  });

  it("is deterministic regardless of candidate input order", () => {
    const shuffled = evalOf(spec.candidates[2]!, spec.candidates[0]!, spec.candidates[1]!);
    for (const s of STRATEGIES) expect(pick(shuffled, s).ranking).toEqual(pick(spec, s).ranking);
  });

  it("round robin: stateless hash of the payment id, uniform, reproducible, propensity 1/k", () => {
    const counts: Record<string, number> = {};
    for (let i = 0; i < 3000; i++) {
      const s = pick(spec, "round_robin", `pay_${i}`);
      expect(s.selection_propensity).toBeCloseTo(1 / 3, 12);
      counts[s.selected!.processor_id] = (counts[s.selected!.processor_id] ?? 0) + 1;
    }
    for (const n of Object.values(counts)) expect(Math.abs(n - 1000)).toBeLessThan(90);
    expect(pick(spec, "round_robin", "pay_42").selected).toEqual(
      pick(spec, "round_robin", "pay_42").selected,
    );
  });

  it("single candidate and no candidates", () => {
    expect(pick(evalOf(cand("psp_b", 0.9, 280, 2500)), "least_cost")).toMatchObject({
      selected: { processor_id: "psp_b" },
      tie_break_rule: "single_candidate",
    });
    expect(pick(evalOf(), "expected_contribution")).toMatchObject({
      selected: null,
      tie_break_rule: "no_candidates",
      selection_propensity: 0,
    });
  });
});

describe("latency estimator", () => {
  const obs = (
    psp: ProviderId,
    country: "US" | "GB",
    ms: number,
    at = "2026-10-10T00:00:00.000Z",
  ) =>
    ({
      processor_id: psp,
      region: country === "US" ? "NA" : "EU",
      issuer_country: country,
      latency_ms: ms,
      created_at: at,
    }) as RoutingObservation;
  it("predicts the region+PSP median, falls back to PSP then the default, never looks ahead", () => {
    const data = [
      ...Array.from({ length: 31 }, (_, i) => obs("psp_a", "US", 200 + i)), // median 215
      ...Array.from({ length: 5 }, () => obs("psp_a", "GB", 900)),
      obs("psp_a", "US", 99_999, "2026-11-02T00:00:00.000Z"),
    ];
    const m = trainLatency(data, "2026-11-01T00:00:00.000Z");
    expect(predictLatency(m, { issuer_country: "US" }, "psp_a")).toEqual({
      p50_ms: 215,
      n: 31,
      fallback_level: "region",
    });
    expect(predictLatency(m, { issuer_country: "GB" }, "psp_a")).toMatchObject({
      fallback_level: "psp",
      n: 36,
    });
    expect(predictLatency(m, { issuer_country: "US" }, "psp_b")).toEqual({
      p50_ms: 400,
      n: 0,
      fallback_level: "default",
    });
    expect(
      predictLatency(emptyLatencyModel(), { issuer_country: "US" }, "psp_a").fallback_level,
    ).toBe("default");
    expect(m.model_version).toMatch(/^lat_[0-9a-f]{12}$/);
  });
});
