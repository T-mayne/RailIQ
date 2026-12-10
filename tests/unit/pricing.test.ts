import { describe, expect, it } from "vitest";
import { SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import {
  PRICING_BOOK_B_INCREASE,
  PRICING_BOOK_V1,
  resolveAgreement,
  validatePricingBook,
  type PricingBook,
} from "../../lib/pricing/agreements.ts";
import { estimateFee, expectedContribution } from "../../lib/pricing/fees.ts";

const US = { acquiring_country: "US" } as const;
const at = "2026-11-10T12:00:00.000Z";
const fee = (
  pid: "psp_a" | "psp_b" | "psp_c",
  payment: Parameters<typeof estimateFee>[0],
  book: PricingBook = PRICING_BOOK_V1,
  when = at,
) =>
  estimateFee(
    payment,
    US,
    resolveAgreement(book, `acct_nova_${pid}`, when)!,
    book,
    SYNTHETIC_FX_V1,
  );
const usd100 = { amount_minor: 10_000, currency: "USD", issuer_country: "US" } as const;

describe("pricing engine", () => {
  it("spec fixture: $100 domestic → A $3.20, B $2.80, C $2.50", () => {
    expect(fee("psp_a", usd100).success_fee_minor).toBe(320);
    expect(fee("psp_b", usd100).success_fee_minor).toBe(280);
    expect(fee("psp_c", usd100).success_fee_minor).toBe(250);
    expect(fee("psp_a", usd100).success_components.map((c) => [c.name, c.amount_minor])).toEqual([
      ["percentage", 290],
      ["fixed", 30],
    ]);
  });

  it("cross-border and FX components are itemised and sum to the total", () => {
    const f = fee("psp_c", { amount_minor: 10_000, currency: "GBP", issuer_country: "GB" });
    // 2.2% = 220p; $0.30 → £0.237 → 24p (HALF_UP); cross-border 1.5% = 150p; FX 1% = 100p.
    expect(f.success_components.map((c) => [c.name, c.amount_minor])).toEqual([
      ["percentage", 220],
      ["fixed", 24],
      ["cross_border", 150],
      ["fx_conversion", 100],
    ]);
    expect(f.success_fee_minor).toBe(494);
    expect(f).toMatchObject({
      currency: "GBP",
      cross_border: true,
      fx_applies: true,
      fx_snapshot_id: SYNTHETIC_FX_V1.id,
    });
  });

  it("failed-attempt fee exists only on C ($0.05)", () => {
    expect(fee("psp_c", usd100).failed_fee_minor).toBe(5);
    expect(fee("psp_a", usd100).failed_fee_minor).toBe(0);
  });

  it("rounds correctly for zero- and three-decimal currencies", () => {
    // ¥15,000 (exp 0): 2.9% = 435; $0.30 → ¥45; FX 1% = 150.
    expect(
      fee("psp_a", {
        amount_minor: 15_000,
        currency: "JPY",
        issuer_country: "US",
      }).success_components.map((c) => c.amount_minor),
    ).toEqual([435, 45, 150]);
    // 30.700 KWD (exp 3): 2.9% of 30700 = 890.3 → 890; $0.30 → 0.0921 KWD → 92.
    expect(
      fee("psp_a", {
        amount_minor: 30_700,
        currency: "KWD",
        issuer_country: "US",
      }).success_components.map((c) => c.amount_minor),
    ).toEqual([890, 92, 307]);
  });

  it("fee change is not retroactive: B is 2.5% before 2026-11-20 and 2.9% from it", () => {
    expect(fee("psp_b", usd100, PRICING_BOOK_B_INCREASE, "2026-11-19T23:59:59.999Z")).toMatchObject(
      { success_fee_minor: 280, agreement_id: "price_psp_b_v1" },
    );
    expect(fee("psp_b", usd100, PRICING_BOOK_B_INCREASE, "2026-11-20T00:00:00.000Z")).toMatchObject(
      { success_fee_minor: 320, agreement_id: "price_psp_b_v2" },
    );
    expect(fee("psp_b", usd100).pricing_version).toBe("novacommerce.pricing.v1/price_psp_b_v1");
  });

  it("rejects overlapping agreements and returns null outside any agreement", () => {
    const overlap: PricingBook = {
      ...PRICING_BOOK_V1,
      agreements: [
        ...PRICING_BOOK_V1.agreements,
        { ...PRICING_BOOK_V1.agreements[0]!, agreement_id: "dup" },
      ],
    };
    expect(() => validatePricingBook(overlap)).toThrow(/Overlapping/);
    expect(
      resolveAgreement(PRICING_BOOK_V1, "acct_nova_psp_a", "2025-06-01T00:00:00.000Z"),
    ).toBeNull();
  });
});

describe("expected contribution", () => {
  const e = (p: number, f: number, d = 0) =>
    expectedContribution({
      amount_minor: 10_000,
      margin_bps: 3000,
      probability: p,
      success_fee_minor: f,
      failed_fee_minor: d,
    }).expected_contribution_minor;
  it("spec example: A $24.92, B $26.38, C $25.03 (2502.5 rounds HALF_UP) — B wins", () => {
    expect([e(0.93, 320), e(0.97, 280), e(0.91, 250)]).toEqual([2492, 2638, 2503]);
  });
  it("subtracts the expected failed-attempt fee and handles p = 0 and p = 1", () => {
    expect(e(0.91, 250, 5)).toBe(2502); // 2502.5 − 0.45 = 2502.05
    expect(e(0, 250, 5)).toBe(-5);
    expect(e(1, 250, 5)).toBe(2750);
    expect(() => e(1.2, 250)).toThrow();
  });
});
