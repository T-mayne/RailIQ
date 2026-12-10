import { describe, expect, it } from "vitest";
import {
  emptyModel,
  logLoss,
  predictApproval,
  trainEstimator,
  tuneEstimator,
} from "../../lib/estimation/hierarchical.ts";
import type { ObservationLabel, RoutingObservation } from "../../lib/estimation/observations.ts";
import type { ProviderId } from "../../lib/payments/types.ts";

let seq = 0;
function obs(o: {
  psp: ProviderId;
  label: ObservationLabel;
  at?: string;
  issuer?: string;
  country?: "US" | "GB" | "DE";
  network?: "visa" | "mastercard";
}): RoutingObservation {
  const id = (++seq).toString().padStart(6, "0");
  const country = o.country ?? "US";
  return {
    observation_id: `obs_${id}`,
    payment_id: `pay_${id}`,
    attempt_id: `att_${id}`,
    created_at: o.at ?? "2026-10-10T00:00:00.000Z",
    processor_id: o.psp,
    account_id: `acct_nova_${o.psp}`,
    issuer_id: o.issuer ?? `iss_${country.toLowerCase()}_a`,
    issuer_country: country,
    region: country === "US" ? "NA" : "EU",
    card_network: o.network ?? "visa",
    funding_type: "credit",
    token_type: "network_token",
    currency: "USD",
    amount_minor: 1000,
    amount_usd_minor: 1000,
    attempt_context: "first_attempt",
    allocation_strategy: "test",
    eligible_processors: ["psp_a", "psp_b"],
    allocation_probability: 0.5,
    label: o.label,
    resolved_by: "response",
    final: true,
    raw_code: null,
    normalized_reason: null,
    failure_class: null,
    latency_ms: 100,
    estimated_fee_minor: 0,
    fee_currency: "USD",
    pricing_version: "t",
    registry_version: "t",
    policy_version: "t",
  };
}
const many = (n: number, f: () => RoutingObservation) => Array.from({ length: n }, f);
const feat = {
  issuer_id: "iss_us_a",
  issuer_country: "US",
  card_network: "visa",
  funding_type: "credit",
} as const;
const params = { prior_strength: 10, min_n: 1, merchant_fallback_probability: 0.9 };
const AS_OF = "2026-11-01T00:00:00.000Z";

describe("hierarchical beta-binomial estimator", () => {
  it("returns the merchant fallback with zero evidence when there is no history", () => {
    expect(predictApproval(emptyModel(0.9), feat, "psp_a")).toMatchObject({
      probability: 0.9,
      trials: 0,
      fallback_level: "merchant_fallback",
    });
  });

  it("smooths each level toward its parent: p = (s + k·p_parent)/(n + k)", () => {
    // 8/10 approvals, all at one issuer: every level has the same counts.
    const m = trainEstimator(
      [
        ...many(8, () => obs({ psp: "psp_a", label: "approved" })),
        ...many(2, () => obs({ psp: "psp_a", label: "issuer_declined" })),
      ],
      params,
      AS_OF,
    );
    let p = 0.9;
    for (let i = 0; i < 4; i++) p = (8 + 10 * p) / (10 + 10); // psp → region → country_network → issuer
    const e = predictApproval(m, feat, "psp_a");
    expect(e.probability).toBeCloseTo(p, 12);
    expect(e).toMatchObject({ successes: 8, trials: 10, fallback_level: "issuer" });
    expect(e.interval_90[0]).toBeLessThan(e.probability);
    expect(e.interval_90[1]).toBeGreaterThan(e.probability);
  });

  it("3 approvals out of 3 never yields 100%", () => {
    const m = trainEstimator(
      many(3, () => obs({ psp: "psp_a", label: "approved", issuer: "iss_us_z" })),
      params,
      AS_OF,
    );
    const e = predictApproval(m, { ...feat, issuer_id: "iss_us_z" }, "psp_a");
    expect(e).toMatchObject({ successes: 3, trials: 3, fallback_level: "issuer" });
    expect(e.probability).toBeLessThan(1);
    expect(e.probability).toBeGreaterThan(0.9);
  });

  it("falls back to a broader level when the specific level has fewer than min_n", () => {
    const data = [
      ...many(50, () => obs({ psp: "psp_b", label: "approved", issuer: "iss_us_b" })),
      ...many(2, () => obs({ psp: "psp_b", label: "approved", issuer: "iss_us_a" })),
    ];
    const m = trainEstimator(data, { ...params, min_n: 30 }, AS_OF);
    expect(predictApproval(m, feat, "psp_b")).toMatchObject({
      fallback_level: "country_network",
      trials: 52,
    });
    // Unseen PSP: no level has data → merchant fallback.
    expect(predictApproval(m, feat, "psp_c")).toMatchObject({
      fallback_level: "merchant_fallback",
      probability: 0.9,
    });
  });

  it("uses only issuer decisions for the target and reports the rest", () => {
    const m = trainEstimator(
      [
        obs({ psp: "psp_a", label: "approved" }),
        obs({ psp: "psp_a", label: "technical_failure" }),
        obs({ psp: "psp_a", label: "requires_action" }),
        obs({ psp: "psp_a", label: "unresolved" }),
      ],
      params,
      AS_OF,
    );
    expect(m.training_observations).toBe(1);
    expect(m.excluded_by_label).toEqual({
      technical_failure: 1,
      requires_action: 1,
      unresolved: 1,
    });
  });

  it("never trains on observations at or after asOf (no look-ahead) and versions the model", () => {
    const before = obs({ psp: "psp_a", label: "approved", at: "2026-10-31T23:59:59.999Z" });
    const after = obs({ psp: "psp_a", label: "issuer_declined", at: AS_OF });
    const m = trainEstimator([before, after], params, AS_OF);
    expect(m.training_observations).toBe(1);
    expect(m.excluded_by_label.after_as_of).toBe(1);
    expect(m.window.to).toBe(before.created_at);
    expect(m.model_version).toMatch(/^hbb_[0-9a-f]{12}$/);
    expect(trainEstimator([before, after], params, AS_OF).model_version).toBe(m.model_version);
    expect(
      trainEstimator([before, after], { ...params, prior_strength: 20 }, AS_OF).model_version,
    ).not.toBe(m.model_version);
  });

  it("tuning picks the grid point with the lowest time-based hold-out log-loss", () => {
    // PSP A approves 90% in every segment; GB issuers on PSP A approve far less.
    const data: RoutingObservation[] = [];
    for (const at of ["2026-10-05T00:00:00.000Z", "2026-10-27T00:00:00.000Z"]) {
      data.push(
        ...many(90, () => obs({ psp: "psp_a", label: "approved", at })),
        ...many(10, () => obs({ psp: "psp_a", label: "issuer_declined", at })),
      );
      data.push(
        ...many(20, () => obs({ psp: "psp_a", label: "approved", at, country: "GB" })),
        ...many(20, () => obs({ psp: "psp_a", label: "issuer_declined", at, country: "GB" })),
      );
    }
    const t = tuneEstimator(data, "2026-10-25T00:00:00.000Z", AS_OF, 0.9, {
      prior_strength: [1, 1000],
      min_n: [1],
    });
    expect(t.results).toHaveLength(2);
    expect(t.best.prior_strength).toBe(1); // segment signal is real; heavy pooling hides it
    expect(t.best.log_loss).toBe(Math.min(...t.results.map((r) => r.log_loss)));
    const m = trainEstimator(
      data,
      { prior_strength: 1, min_n: 1, merchant_fallback_probability: 0.9 },
      "2026-10-25T00:00:00.000Z",
    );
    expect(
      logLoss(
        m,
        data.filter((o) => o.created_at >= "2026-10-25T00:00:00.000Z"),
      ).n,
    ).toBe(140);
  });
});
