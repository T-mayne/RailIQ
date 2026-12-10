import type { ProviderId } from "../payments/types.ts";

/**
 * Versioned merchant pricing agreements (spec §11, PRICE-01). Hypothetical rates.
 * An agreement is immutable once active; a rate change is a NEW agreement with a later
 * effective_from, so historical decisions keep the economics they were made with.
 * Fixed amounts are defined in USD and converted with the stored FX snapshot.
 */
export interface PricingAgreement {
  agreement_id: string;
  version: number;
  processor_id: ProviderId;
  account_id: string;
  success_pct_bps: number;
  success_fixed_usd_minor: number;
  cross_border_pct_bps: number;
  fx_pct_bps: number;
  failed_attempt_fixed_usd_minor: number;
  /** [effective_from, effective_to) in ISO time; effective_to null = open-ended. */
  effective_from: string;
  effective_to: string | null;
}

export interface PricingBook {
  book_version: string;
  /** Currency merchants are settled in; presentment in another currency incurs the FX fee. */
  settlement_currency: "USD";
  agreements: PricingAgreement[];
}

const START = "2026-01-01T00:00:00.000Z";
const FEE_CHANGE_AT = "2026-11-20T00:00:00.000Z";

const base = (
  processor_id: ProviderId,
  pct: number,
  crossBorder: number,
  failed: number,
  version = 1,
  from = START,
  to: string | null = null,
): PricingAgreement => ({
  agreement_id: `price_${processor_id}_v${version}`,
  version,
  processor_id,
  account_id: `acct_nova_${processor_id}`,
  success_pct_bps: pct,
  success_fixed_usd_minor: 30,
  cross_border_pct_bps: crossBorder,
  fx_pct_bps: 100,
  failed_attempt_fixed_usd_minor: failed,
  effective_from: from,
  effective_to: to,
});

/** Default book: A 2.9% + $0.30, B 2.5% + $0.30, C 2.2% + $0.30 (owner-approved, M4). */
export const PRICING_BOOK_V1: PricingBook = {
  book_version: "novacommerce.pricing.v1",
  settlement_currency: "USD",
  agreements: [base("psp_a", 290, 100, 0), base("psp_b", 250, 100, 0), base("psp_c", 220, 150, 5)],
};

/** Fee-change scenario (ADR-014): PSP B moves from 2.5% to 2.9% on 2026-11-20. */
export const PRICING_BOOK_B_INCREASE: PricingBook = {
  book_version: "novacommerce.pricing.b_increase.v1",
  settlement_currency: "USD",
  agreements: [
    base("psp_a", 290, 100, 0),
    base("psp_b", 250, 100, 0, 1, START, FEE_CHANGE_AT),
    base("psp_b", 290, 100, 0, 2, FEE_CHANGE_AT, null),
    base("psp_c", 220, 150, 5),
  ],
};

export const PRICING_BOOKS = { v1: PRICING_BOOK_V1, b_increase: PRICING_BOOK_B_INCREASE } as const;

const active = (a: PricingAgreement, at: string) =>
  a.effective_from <= at && (a.effective_to === null || at < a.effective_to);

/** Throws if two agreements for one account overlap in time. */
export function validatePricingBook(book: PricingBook): void {
  for (const a of book.agreements) {
    for (const b of book.agreements) {
      if (a === b || a.account_id !== b.account_id) continue;
      const aEnd = a.effective_to ?? "9999";
      const bEnd = b.effective_to ?? "9999";
      if (a.effective_from < bEnd && b.effective_from < aEnd) {
        throw new Error(
          `Overlapping agreements ${a.agreement_id} and ${b.agreement_id} in ${book.book_version}`,
        );
      }
    }
  }
}

export function resolveAgreement(
  book: PricingBook,
  accountId: string,
  at: string,
): PricingAgreement | null {
  return book.agreements.find((a) => a.account_id === accountId && active(a, at)) ?? null;
}

for (const b of Object.values(PRICING_BOOKS)) validatePricingBook(b);
