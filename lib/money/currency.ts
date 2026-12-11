/**
 * Currency registry and integer minor-unit money helpers.
 *
 * Rules (engineering rule 2):
 *  - Money is always an integer count of the currency's minor unit (cents, pence, paise...).
 *  - Exponents differ by currency; never assume two decimals.
 *  - Rounding is explicit: HALF_UP (away from zero on .5) unless stated otherwise.
 *  - Amounts in different currencies are never added together without an FX snapshot.
 */

export const CURRENCIES = {
  USD: { code: "USD", exponent: 2, name: "US dollar" },
  GBP: { code: "GBP", exponent: 2, name: "Pound sterling" },
  EUR: { code: "EUR", exponent: 2, name: "Euro" },
  BRL: { code: "BRL", exponent: 2, name: "Brazilian real" },
  INR: { code: "INR", exponent: 2, name: "Indian rupee" },
  GHS: { code: "GHS", exponent: 2, name: "Ghanaian cedi" },
  // Included to prove exponent handling is not hard-coded to 2. Not used by NovaCommerce traffic.
  JPY: { code: "JPY", exponent: 0, name: "Japanese yen" },
  KWD: { code: "KWD", exponent: 3, name: "Kuwaiti dinar" },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.prototype.hasOwnProperty.call(CURRENCIES, value);
}

export function exponentOf(currency: CurrencyCode): number {
  return CURRENCIES[currency].exponent;
}

/** Largest minor-unit amount RailIQ accepts for a single payment (guards overflow/abuse). */
export const MAX_AMOUNT_MINOR = 1_000_000_000_000; // 10^12 minor units

export function assertMinorUnits(amountMinor: number, label = "amount_minor"): void {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new MoneyError(`${label} must be a safe integer of minor units, got ${amountMinor}`);
  }
  if (Math.abs(amountMinor) > MAX_AMOUNT_MINOR) {
    throw new MoneyError(`${label} exceeds maximum ${MAX_AMOUNT_MINOR}`);
  }
}

export class MoneyError extends Error {
  override name = "MoneyError";
}

/**
 * Parse a decimal string (e.g. "149.99") into minor units for the currency.
 * Rejects more fractional digits than the currency supports — callers must round explicitly first.
 * Floats are deliberately not accepted, to avoid binary floating-point money errors.
 */
export function parseDecimalToMinor(decimal: string, currency: CurrencyCode): number {
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(decimal.trim());
  if (!match) throw new MoneyError(`Invalid decimal amount: "${decimal}"`);
  const [, sign, whole = "0", frac = ""] = match;
  const exp = exponentOf(currency);
  if (frac.length > exp) {
    throw new MoneyError(`${currency} supports ${exp} decimal places; got "${decimal}"`);
  }
  const minor = Number(whole + frac.padEnd(exp, "0"));
  const result = sign ? -minor : minor;
  assertMinorUnits(result);
  return result;
}

/** Format minor units as a plain decimal string, e.g. (14999, "USD") -> "149.99". */
export function formatMinor(amountMinor: number, currency: CurrencyCode): string {
  assertMinorUnits(amountMinor);
  const exp = exponentOf(currency);
  const negative = amountMinor < 0;
  const digits = String(Math.abs(amountMinor)).padStart(exp + 1, "0");
  const whole = exp === 0 ? digits : digits.slice(0, -exp);
  const frac = exp === 0 ? "" : "." + digits.slice(-exp);
  return `${negative ? "-" : ""}${whole}${frac}`;
}

/**
 * Integer division of a BigInt with HALF_UP rounding (ties away from zero).
 * This is the single rounding primitive used by FX and (later) fee calculation.
 */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new MoneyError("Division by zero");
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = n / d;
  const r = n % d;
  const rounded = r * 2n >= d ? q + 1n : q;
  return negative ? -rounded : rounded;
}
