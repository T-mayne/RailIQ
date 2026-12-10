import { describe, expect, it } from "vitest";
import {
  applyFilter,
  approvalHeatmap,
  feeBreakdown,
  latencyHistogram,
  breakdown,
  declineBreakdown,
  PREDICATES,
  processorBreakdown,
  summarize,
  trafficShare,
  wilson,
  type AnalyticsContext,
  type RateValue,
} from "../../lib/analytics/compute.ts";
import { METRICS } from "../../lib/analytics/definitions.ts";
import {
  outcomeFromEvents,
  type AttemptFact,
  type PaymentFact,
} from "../../lib/analytics/facts.ts";
import { computeRoi, SPEC_ROI_EXAMPLE } from "../../lib/analytics/roi.ts";
import {
  can,
  PERMISSIONS,
  readCookie,
  signSession,
  verifySession,
} from "../../lib/auth/session.ts";
import { SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import { convertMinor } from "../../lib/money/fx.ts";

const ctx: AnalyticsContext = { fx: SYNTHETIC_FX_V1, reporting_currency: "USD", margin_bps: 3000 };

let n = 0;
function att(p: Partial<AttemptFact>): AttemptFact {
  return {
    attempt_id: `att_${++n}`,
    attempt_index: 1,
    attempt_context: "first_attempt",
    processor_id: "psp_a",
    status: "authorized",
    normalized_reason: null,
    failure_class: null,
    latency_ms: 100,
    estimated_fee_minor: 30,
    fee_currency: "USD",
    actual_fee_minor: null,
    created_at: "2026-11-12T10:00:00.000Z",
    ...p,
  };
}
function pay(p: Partial<PaymentFact>): PaymentFact {
  return {
    payment_id: `pay_${++n}`,
    order_id: `o_${n}`,
    run_id: "run_x",
    amount_minor: 10_000,
    currency: "USD",
    status: "authorized",
    processor_id: "psp_a",
    failure_reason: null,
    amount_captured_minor: 0,
    policy_version: "pol_x",
    strategy: "expected_contribution",
    issuer_country: "US",
    card_network: "visa",
    funding_type: "credit",
    created_at: "2026-11-12T10:00:00.000Z",
    first_outcome_at: "2026-11-12T10:00:00.300Z",
    ever_unknown: false,
    attempts: [att({})],
    ...p,
  };
}

/**
 * Hand-built fixture with every tricky case:
 *  1 authorized first attempt, captured in full           (USD 100)
 *  2 tech failure on A, recovered on B by retry, captured 60 (USD 100)
 *  3 issuer decline                                       (USD 100)
 *  4 no eligible route (not routed, not eligible)          (USD 100)
 *  5 no healthy route (not routed, but eligible)           (USD 100)
 *  6 lost response, still unknown                          (USD 100)
 *  7 EUR 50.00 authorized, captured                         (EUR)
 */
function fixture() {
  return [
    pay({ status: "captured", amount_captured_minor: 10_000 }),
    pay({
      status: "captured",
      processor_id: "psp_b",
      amount_captured_minor: 6_000,
      attempts: [
        att({
          status: "confirmed_failure",
          failure_class: "technical",
          normalized_reason: "processor_unavailable",
          latency_ms: 50,
        }),
        att({
          attempt_index: 2,
          attempt_context: "retry",
          processor_id: "psp_b",
          latency_ms: 300,
          estimated_fee_minor: 40,
        }),
      ],
      first_outcome_at: "2026-11-12T10:00:00.600Z",
    }),
    pay({
      status: "failed",
      failure_reason: "insufficient_funds",
      attempts: [
        att({
          status: "confirmed_failure",
          failure_class: "issuer_decline",
          normalized_reason: "insufficient_funds",
          estimated_fee_minor: 5,
        }),
      ],
    }),
    pay({
      status: "failed",
      failure_reason: "no_eligible_route",
      processor_id: null,
      attempts: [],
      first_outcome_at: "2026-11-12T10:00:00.001Z",
    }),
    pay({
      status: "failed",
      failure_reason: "no_healthy_route",
      processor_id: null,
      attempts: [],
      first_outcome_at: "2026-11-12T10:00:00.001Z",
    }),
    pay({
      status: "unknown",
      ever_unknown: true,
      attempts: [att({ status: "unknown", latency_ms: null })],
    }),
    pay({
      status: "captured",
      currency: "EUR",
      amount_minor: 5_000,
      amount_captured_minor: 5_000,
      issuer_country: "DE",
      attempts: [att({ fee_currency: "EUR", estimated_fee_minor: 20 })],
    }),
  ];
}

describe("metric definitions (ANA-01)", () => {
  it("every metric declares numerator, unit and counting basis", () => {
    for (const m of Object.values(METRICS)) {
      expect(m.numerator.length).toBeGreaterThan(5);
      expect(["payments", "attempts", "operations"]).toContain(m.counted_by);
      if (m.unit === "rate") expect(m.denominator).toBeTruthy();
    }
  });
});

describe("summarize: hand-computed fixture (ANA-02)", () => {
  const facts = fixture();
  const s = summarize(facts, ctx);
  const eur = (minor: number) => convertMinor(minor, "EUR", "USD", SYNTHETIC_FX_V1);
  const r = (x: unknown) => x as RateValue;

  it("counts every request and reports not-routed separately", () => {
    expect(s.payment_requests).toBe(7);
    expect(s.not_routed).toBe(2);
    expect(s.not_routed_by_reason).toEqual({ no_eligible_route: 1, no_healthy_route: 1 });
  });
  it("volumes are value-based in the reporting currency", () => {
    expect(s.attempted_volume).toBe(4 * 10_000 + eur(5_000));
    expect(s.authorized_volume).toBe(2 * 10_000 + eur(5_000));
    expect(s.captured_volume).toBe(10_000 + 6_000 + eur(5_000));
    expect(r(s.capture_rate).numerator).toBe(s.captured_volume);
    expect(r(s.capture_rate).denominator).toBe(s.authorized_volume);
  });
  it("first-attempt rate has both denominators; the retry recovery is not a first-attempt success", () => {
    expect(r(s.first_attempt_auth_rate)).toMatchObject({ numerator: 2, denominator: 5 });
    expect(r(s.first_attempt_auth_rate_requests)).toMatchObject({ numerator: 2, denominator: 7 });
  });
  it("eventual authorization excludes only not-eligible requests; no-healthy-route stays in", () => {
    expect(r(s.eventual_auth_rate)).toMatchObject({ numerator: 3, denominator: 6 });
  });
  it("attempt approval counts attempts, retry recovery counts payments", () => {
    expect(r(s.attempt_approval_rate)).toMatchObject({ numerator: 3, denominator: 6 });
    expect(r(s.retry_recovery_rate)).toMatchObject({ numerator: 1, denominator: 1 });
    expect(s.recovered_volume).toBe(10_000);
  });
  it("pending, unknown, duplicates and technical errors", () => {
    expect(s.pending_payments).toBe(1);
    expect(r(s.unknown_outcome_rate)).toMatchObject({ numerator: 1, denominator: 5 });
    expect(r(s.duplicate_auth_rate)).toMatchObject({ numerator: 0, denominator: 7 });
    expect(r(s.technical_error_rate)).toMatchObject({ numerator: 1, denominator: 6 });
  });
  it("fees include failed attempts; contribution = captured × margin − fees; variance unavailable", () => {
    const fees = 30 + 30 + 40 + 5 + 30 + eur(20);
    expect(s.estimated_fees).toBe(fees);
    expect(s.contribution).toBe(
      Math.floor(((s.captured_volume as number) * 3000 + 5000) / 10_000) - fees,
    );
    expect(s.fee_variance).toBeNull();
    expect(s.incremental_contribution).toBeNull();
  });
  it("latency percentiles ignore attempts without a latency", () => {
    expect((s.processor_latency as { n: number }).n).toBe(5);
    expect((s.completion_latency as { n: number }).n).toBe(7);
  });
});

describe("drill-down predicates reconcile with the KPIs", () => {
  const facts = fixture();
  const s = summarize(facts, ctx);
  it("each KPI's numerator equals the size of its drill-down list", () => {
    expect(facts.filter(PREDICATES.authorized).length).toBe(
      (s.eventual_auth_rate as RateValue).numerator,
    );
    expect(facts.filter(PREDICATES.first_attempt_authorized).length).toBe(
      (s.first_attempt_auth_rate as RateValue).numerator,
    );
    expect(facts.filter(PREDICATES.recovered).length).toBe(
      (s.retry_recovery_rate as RateValue).numerator,
    );
    expect(facts.filter(PREDICATES.pending).length).toBe(s.pending_payments);
    expect(facts.filter(PREDICATES.not_routed).length).toBe(s.not_routed);
    expect(summarize(facts.filter(PREDICATES.authorized), ctx).authorized_volume).toBe(
      s.authorized_volume,
    );
  });
  it("breakdown segments sum to the whole", () => {
    const rows = breakdown(facts, "region", ctx);
    expect(rows.reduce((t, r) => t + r.payments, 0)).toBe(7);
    expect(rows.reduce((t, r) => t + r.authorized_volume, 0)).toBe(s.authorized_volume);
  });
  it("processor statistics are attempt-based and shares sum to 1", () => {
    const rows = processorBreakdown(facts, ctx);
    expect(rows.reduce((t, r) => t + r.attempts, 0)).toBe(6);
    expect(rows.reduce((t, r) => t + (r.first_attempt_share.value ?? 0), 0)).toBeCloseTo(1, 10);
  });
  it("decline reasons and traffic share", () => {
    expect(
      declineBreakdown(facts)
        .map((d) => d.key)
        .sort(),
    ).toEqual(["insufficient_funds", "processor_unavailable"]);
    const t = trafficShare(facts, "hour");
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ total: 7, psp_a: 5, not_routed: 2 });
  });
  it("filters: processor keeps payments with an attempt there; region and amount bounds", () => {
    expect(applyFilter(facts, { processor: "psp_b" }, ctx)).toHaveLength(1);
    expect(applyFilter(facts, { region: "EU" }, ctx)).toHaveLength(1);
    expect(applyFilter(facts, { min_amount: 9_000 }, ctx)).toHaveLength(6);
    const onlyB = summarize(applyFilter(facts, { processor: "psp_b" }, ctx), ctx, {
      processor: "psp_b",
    });
    expect((onlyB.attempt_approval_rate as RateValue).denominator).toBe(1);
  });
  it("an empty set yields nulls, never NaN or invented values", () => {
    const e = summarize([], ctx);
    expect(e.payment_requests).toBe(0);
    expect((e.eventual_auth_rate as RateValue).value).toBeNull();
    expect(JSON.stringify(e)).not.toContain("NaN");
  });
});

describe("outcomeFromEvents", () => {
  it("first outcome skips routing/authorizing; unknown is remembered after resolution", () => {
    expect(
      outcomeFromEvents([
        { new_status: "authorizing", occurred_at: "2026-01-01T00:00:00.010Z" },
        { new_status: "routing", occurred_at: "2026-01-01T00:00:00.000Z" },
        { new_status: "unknown", occurred_at: "2026-01-01T00:00:00.500Z" },
        { new_status: "authorized", occurred_at: "2026-01-01T00:00:09.000Z" },
      ]),
    ).toEqual({ first_outcome_at: "2026-01-01T00:00:00.500Z", ever_unknown: true });
  });
});

describe("wilson interval", () => {
  it("is bounded and contains the point estimate; null for n = 0", () => {
    const w = wilson(45, 50);
    expect(w.low!).toBeLessThan(0.9);
    expect(w.high!).toBeGreaterThan(0.9);
    expect(w.high!).toBeLessThanOrEqual(1);
    expect(wilson(0, 0)).toEqual({ low: null, high: null });
  });
});

describe("ROI model (spec §17 example)", () => {
  it("reproduces $1.5M recovered, $92,000 savings, $542,000/month, $6.504M/year", () => {
    const r = computeRoi(SPEC_ROI_EXAMPLE);
    expect(r.recovered_minor).toBe(1_500_000_00);
    expect(r.fee_savings_minor).toBe(92_000_00);
    expect(r.margin_on_recovered_minor).toBe(450_000_00);
    expect(r.monthly_contribution_minor).toBe(542_000_00);
    expect(r.annual_contribution_minor).toBe(6_504_000_00);
  });
  it("does not double count fee savings on recovered volume, and rejects impossible inputs", () => {
    const r = computeRoi({ ...SPEC_ROI_EXAMPLE, uplift_bps: 0 });
    expect(r.monthly_contribution_minor).toBe(92_000_00);
    expect(() => computeRoi({ ...SPEC_ROI_EXAMPLE, baseline_auth_bps: 9_900 })).toThrow(/100%/);
    expect(() => computeRoi({ ...SPEC_ROI_EXAMPLE, uplift_bps: -1 })).toThrow();
  });
});

describe("sessions and permissions (SEC-04)", () => {
  const secret = "sess_test_secret";
  const now = Date.parse("2026-12-10T10:00:00Z");
  it("round-trips, expires, and rejects tampering or the wrong secret", () => {
    const t = signSession("usr_demo_admin", secret, now);
    expect(verifySession(t, secret, now + 1000)?.user_id).toBe("usr_demo_admin");
    expect(verifySession(t, secret, now + 8 * 3600_000)).toBeNull();
    expect(verifySession(t, "other", now)).toBeNull();
    const [payload, sig] = t.split(".");
    const forged = Buffer.from(
      JSON.stringify({ user_id: "usr_demo_admin", issued_at: now, expires_at: now + 9e9 }),
    ).toString("base64url");
    expect(verifySession(`${forged}.${sig}`, secret, now)).toBeNull();
    expect(verifySession(`${payload}.${sig}.x`, secret, now)).toBeNull();
    expect(verifySession(undefined, secret, now)).toBeNull();
  });
  it("role table: viewer reads only; analyst simulates/drafts; only admin activates and controls", () => {
    expect(can("viewer", "read")).toBe(true);
    expect(can("viewer", "simulate")).toBe(false);
    expect(can("analyst", "draft_policy")).toBe(true);
    expect(can("analyst", "activate_policy")).toBe(false);
    expect(can("admin", "control_simulation")).toBe(true);
    for (const roles of Object.values(PERMISSIONS)) expect(roles).toContain("admin");
  });
  it("reads cookies by exact name", () => {
    expect(readCookie("a=1; railiq_session=x.y; b=2", "railiq_session")).toBe("x.y");
    expect(readCookie("xrailiq_session=z", "railiq_session")).toBeUndefined();
  });
});

describe("M7b analysis views reconcile with the summary", () => {
  const facts = fixture();
  const s = summarize(facts, ctx);
  it("heatmap cells partition submitted attempts and approvals", () => {
    const cells = approvalHeatmap(facts);
    expect(cells.reduce((t, c) => t + c.attempts, 0)).toBe(
      (s.attempt_approval_rate as RateValue).denominator,
    );
    expect(cells.reduce((t, c) => t + c.attempt_approval_rate.numerator, 0)).toBe(
      (s.attempt_approval_rate as RateValue).numerator,
    );
    expect(cells.find((c) => c.country === "DE")).toMatchObject({
      processor_id: "psp_a",
      attempts: 1,
    });
  });
  it("latency histogram counts every attempt with a latency exactly once", () => {
    const h = latencyHistogram(facts);
    expect(h.reduce((t, p) => t + p.attempts, 0)).toBe((s.processor_latency as { n: number }).n);
    const a = h.find((p) => p.processor_id === "psp_a")!;
    expect(a.bins.find((b) => b.label === "0–100 ms")!.attempts).toBe(1); // the 50 ms failure
    expect(a.bins.find((b) => b.label === "100–200 ms")!.attempts).toBe(3);
  });
  it("fee breakdown sums to estimated fees; bps are per attempted volume", () => {
    const f = feeBreakdown(facts, ctx);
    expect(f.reduce((t, r) => t + r.estimated_fees, 0)).toBe(s.estimated_fees);
    const usdA = f.find((r) => r.processor_id === "psp_a" && r.currency === "USD")!;
    expect(usdA).toMatchObject({
      attempts: 4,
      estimated_fees: 95,
      attempted_volume: 40_000,
      fee_bps: 24,
    });
  });
});
