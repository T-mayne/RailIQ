import { describe, expect, it } from "vitest";
import { SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import {
  divRoundHalfUp,
  exponentOf,
  formatMinor,
  MoneyError,
  parseDecimalToMinor,
} from "../../lib/money/currency.ts";
import { convertMinor } from "../../lib/money/fx.ts";

describe("currency minor units", () => {
  it("uses currency-specific exponents, not a fixed two decimals", () => {
    expect(exponentOf("USD")).toBe(2);
    expect(exponentOf("JPY")).toBe(0);
    expect(exponentOf("KWD")).toBe(3);
    expect(parseDecimalToMinor("149.99", "USD")).toBe(14999);
    expect(parseDecimalToMinor("1500", "JPY")).toBe(1500);
    expect(parseDecimalToMinor("1.234", "KWD")).toBe(1234);
  });

  it("rejects more precision than the currency supports instead of silently rounding", () => {
    expect(() => parseDecimalToMinor("1.005", "USD")).toThrow(MoneyError);
    expect(() => parseDecimalToMinor("10.5", "JPY")).toThrow(MoneyError);
    expect(() => parseDecimalToMinor("abc", "USD")).toThrow(MoneyError);
  });

  it("formats minor units round-trip", () => {
    expect(formatMinor(14999, "USD")).toBe("149.99");
    expect(formatMinor(5, "USD")).toBe("0.05");
    expect(formatMinor(-1234, "KWD")).toBe("-1.234");
    expect(formatMinor(1500, "JPY")).toBe("1500");
  });

  it("rejects non-integer minor units", () => {
    expect(() => formatMinor(10.5, "USD")).toThrow(MoneyError);
  });

  it("rounds HALF_UP (ties away from zero)", () => {
    expect(divRoundHalfUp(5n, 2n)).toBe(3n);
    expect(divRoundHalfUp(-5n, 2n)).toBe(-3n);
    expect(divRoundHalfUp(4n, 3n)).toBe(1n);
    expect(divRoundHalfUp(2492400n, 100000n)).toBe(25n); // 24.924 -> 25
  });
});

describe("FX conversion with a fixed synthetic snapshot", () => {
  it("converts with a single explicit rounding step", () => {
    // $100.00 -> GBP at 0.79 = £79.00
    expect(convertMinor(10000, "USD", "GBP", SYNTHETIC_FX_V1)).toBe(7900);
    // £79.00 -> USD = $100.00
    expect(convertMinor(7900, "GBP", "USD", SYNTHETIC_FX_V1)).toBe(10000);
    // $1.00 -> JPY (exponent 0) = ¥150
    expect(convertMinor(100, "USD", "JPY", SYNTHETIC_FX_V1)).toBe(150);
    // $1.00 -> KWD (exponent 3) = 0.307 KWD
    expect(convertMinor(100, "USD", "KWD", SYNTHETIC_FX_V1)).toBe(307);
    // cross rate GBP -> EUR goes via base: 1.00 GBP = 0.92/0.79 EUR = 1.16455.. -> 116
    expect(convertMinor(100, "GBP", "EUR", SYNTHETIC_FX_V1)).toBe(116);
  });

  it("is identity for same currency and rejects missing rates", () => {
    expect(convertMinor(12345, "EUR", "EUR", SYNTHETIC_FX_V1)).toBe(12345);
    const partial = { ...SYNTHETIC_FX_V1, rates_e8: {} };
    expect(() => convertMinor(100, "USD", "GBP", partial)).toThrow(MoneyError);
  });
});
