import { divRoundHalfUp, type CurrencyCode } from "../money/currency.ts";
import { convertMinor, type FxSnapshot } from "../money/fx.ts";
import type { CountryCode } from "../payments/types.ts";
import type { PricingAgreement, PricingBook } from "./agreements.ts";

/**
 * Fee estimation (spec §11, PRICE-02/03). All amounts are integer minor units in the payment's
 * presentment currency. Each component is rounded HALF_UP on its own, then summed, so the
 * breakdown always adds up to the total. Estimates are stored with the agreement and FX
 * snapshot that produced them and are never overwritten by actual fees (M12).
 */
export interface FeeComponent {
  name: "percentage" | "fixed" | "cross_border" | "fx_conversion" | "failed_attempt_fixed";
  rate_bps?: number;
  source_usd_minor?: number;
  amount_minor: number;
}

export interface FeeEstimate {
  currency: CurrencyCode;
  success_fee_minor: number;
  failed_fee_minor: number;
  success_components: FeeComponent[];
  failed_components: FeeComponent[];
  agreement_id: string;
  pricing_version: string;
  book_version: string;
  fx_snapshot_id: string;
  cross_border: boolean;
  fx_applies: boolean;
}

const pct = (amount: number, bps: number) =>
  Number(divRoundHalfUp(BigInt(amount) * BigInt(bps), 10_000n));

export function estimateFee(
  payment: { amount_minor: number; currency: CurrencyCode; issuer_country: CountryCode },
  account: { acquiring_country: CountryCode },
  agreement: PricingAgreement,
  book: PricingBook,
  fx: FxSnapshot,
): FeeEstimate {
  const crossBorder = payment.issuer_country !== account.acquiring_country;
  const fxApplies = payment.currency !== book.settlement_currency;
  const success: FeeComponent[] = [
    {
      name: "percentage",
      rate_bps: agreement.success_pct_bps,
      amount_minor: pct(payment.amount_minor, agreement.success_pct_bps),
    },
    {
      name: "fixed",
      source_usd_minor: agreement.success_fixed_usd_minor,
      amount_minor: convertMinor(agreement.success_fixed_usd_minor, "USD", payment.currency, fx),
    },
  ];
  if (crossBorder && agreement.cross_border_pct_bps > 0) {
    success.push({
      name: "cross_border",
      rate_bps: agreement.cross_border_pct_bps,
      amount_minor: pct(payment.amount_minor, agreement.cross_border_pct_bps),
    });
  }
  if (fxApplies && agreement.fx_pct_bps > 0) {
    success.push({
      name: "fx_conversion",
      rate_bps: agreement.fx_pct_bps,
      amount_minor: pct(payment.amount_minor, agreement.fx_pct_bps),
    });
  }
  const failed: FeeComponent[] =
    agreement.failed_attempt_fixed_usd_minor > 0
      ? [
          {
            name: "failed_attempt_fixed",
            source_usd_minor: agreement.failed_attempt_fixed_usd_minor,
            amount_minor: convertMinor(
              agreement.failed_attempt_fixed_usd_minor,
              "USD",
              payment.currency,
              fx,
            ),
          },
        ]
      : [];
  const sum = (xs: FeeComponent[]) => xs.reduce((n, x) => n + x.amount_minor, 0);
  return {
    currency: payment.currency,
    success_fee_minor: sum(success),
    failed_fee_minor: sum(failed),
    success_components: success,
    failed_components: failed,
    agreement_id: agreement.agreement_id,
    pricing_version: `${book.book_version}/${agreement.agreement_id}`,
    book_version: book.book_version,
    fx_snapshot_id: fx.id,
    cross_border: crossBorder,
    fx_applies: fxApplies,
  };
}

/**
 * Expected contribution (spec §11): E = p·(V·m − F) − (1 − p)·D, in minor units, HALF_UP.
 * p is quantized to parts-per-million so the arithmetic is exact integer math.
 * V1 limitation (stated): assumes a successful authorization is captured and earns margin.
 */
export function expectedContribution(input: {
  amount_minor: number;
  margin_bps: number;
  probability: number;
  success_fee_minor: number;
  failed_fee_minor: number;
}): { expected_contribution_minor: number; gross_margin_minor: number; probability_ppm: number } {
  if (!(input.probability >= 0 && input.probability <= 1))
    throw new Error("probability must be in [0, 1]");
  const ppm = BigInt(Math.round(input.probability * 1_000_000));
  const vm = divRoundHalfUp(BigInt(input.amount_minor) * BigInt(input.margin_bps), 10_000n);
  const numerator =
    ppm * (vm - BigInt(input.success_fee_minor)) -
    (1_000_000n - ppm) * BigInt(input.failed_fee_minor);
  return {
    expected_contribution_minor: Number(divRoundHalfUp(numerator, 1_000_000n)),
    gross_margin_minor: Number(vm),
    probability_ppm: Number(ppm),
  };
}
