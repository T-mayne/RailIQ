import {
  assertMinorUnits,
  divRoundHalfUp,
  exponentOf,
  MoneyError,
  type CurrencyCode,
} from "./currency.ts";

/**
 * An immutable FX snapshot. Rates are stored as integers scaled by 10^8 to avoid floats.
 * `rates_e8[C]` = units of currency C per 1 unit of the base currency, times 10^8.
 *
 * All snapshots used in Phase 1 are SYNTHETIC and are not market data.
 */
export interface FxSnapshot {
  readonly id: string;
  readonly base: CurrencyCode;
  readonly as_of: string; // ISO-8601 UTC
  readonly source: "synthetic";
  readonly rates_e8: Readonly<Partial<Record<CurrencyCode, bigint>>>;
}

const SCALE = 100_000_000n;

function rateOf(snapshot: FxSnapshot, currency: CurrencyCode): bigint {
  if (currency === snapshot.base) return SCALE;
  const rate = snapshot.rates_e8[currency];
  if (rate === undefined || rate <= 0n) {
    throw new MoneyError(`FX snapshot ${snapshot.id} has no rate for ${currency}`);
  }
  return rate;
}

/**
 * Convert an integer minor-unit amount between currencies using one snapshot.
 * Exact rational arithmetic in BigInt, single HALF_UP rounding step at the end.
 */
export function convertMinor(
  amountMinor: number,
  from: CurrencyCode,
  to: CurrencyCode,
  snapshot: FxSnapshot,
): number {
  assertMinorUnits(amountMinor);
  if (from === to) return amountMinor;
  const fromRate = rateOf(snapshot, from);
  const toRate = rateOf(snapshot, to);
  const fromExp = BigInt(exponentOf(from));
  const toExp = BigInt(exponentOf(to));
  // amount_to_minor = amount_from_minor / 10^fromExp * (toRate / fromRate) * 10^toExp
  const numerator = BigInt(amountMinor) * toRate * 10n ** toExp;
  const denominator = fromRate * 10n ** fromExp;
  const result = Number(divRoundHalfUp(numerator, denominator));
  assertMinorUnits(result, "converted amount");
  return result;
}
