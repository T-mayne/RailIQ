import { describe, expect, it } from "vitest";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import { NOVACOMMERCE_WORLD_V1, NOVACOMMERCE_WORLD_V2 } from "../../simulator/config/world.ts";
import {
  computeStats,
  CSV_COLUMNS,
  generatePopulation,
  PAN_LIKE,
  sha256,
  toCsv,
  validatePopulation,
} from "../../simulator/generators/population.ts";

const gen = (seed: number, requestCount: number) =>
  generatePopulation({
    seed,
    world: NOVACOMMERCE_WORLD_V1,
    merchant: NOVACOMMERCE_V1,
    fx: SYNTHETIC_FX_V1,
    requestCount,
  });

describe("synthetic population generator", () => {
  const big = gen(42, 20_000);

  it("is deterministic: same seed and config version give byte-identical output", () => {
    const a = toCsv(gen(42, 3_000).requests, CSV_COLUMNS);
    const b = toCsv(gen(42, 3_000).requests, CSV_COLUMNS);
    expect(sha256(a)).toBe(sha256(b));
  });

  it("different seeds vary the population", () => {
    const a = toCsv(gen(42, 3_000).requests, CSV_COLUMNS);
    const b = toCsv(gen(43, 3_000).requests, CSV_COLUMNS);
    expect(sha256(a)).not.toBe(sha256(b));
  });

  it("passes schema, reference, ordering, bounds and PAN-scan validation", () => {
    const report = validatePopulation(big, NOVACOMMERCE_WORLD_V1);
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("contains no PAN-like numbers, CVV or expiry fields", () => {
    const text = JSON.stringify(big);
    expect(PAN_LIKE.test(text)).toBe(false);
    expect(text).not.toMatch(/"(pan|card_number|cvv|cvc|expiry|exp_month|exp_year)"/i);
  });

  it("produces the configured issuer-country mix within tolerance", () => {
    const s = computeStats(big, NOVACOMMERCE_WORLD_V1);
    const target = { US: 0.4, GB: 0.2, DE: 0.15, BR: 0.1, IN: 0.1, GH: 0.05 };
    for (const [k, v] of Object.entries(target)) {
      expect(Math.abs((s.issuer_country_share[k] ?? 0) - v)).toBeLessThan(0.02);
    }
  });

  it("produces the configured amount-bucket mix and a plausible average", () => {
    const s = computeStats(big, NOVACOMMERCE_WORLD_V1);
    expect(s.amount_bucket_share["out_of_range"]).toBeUndefined();
    const target: Record<string, number> = {
      "$5–25": 0.17,
      "$25–50": 0.26,
      "$50–100": 0.3,
      "$100–250": 0.2,
      "$250–500": 0.05,
      "$500–1,500": 0.02,
    };
    for (const [k, v] of Object.entries(target)) {
      expect(Math.abs((s.amount_bucket_share[k] ?? 0) - v)).toBeLessThan(0.015);
    }
    // Log-uniform within buckets gives an average near (not forced to) $100.
    expect(s.avg_amount_reporting_minor).toBeGreaterThan(8_000);
    expect(s.avg_amount_reporting_minor).toBeLessThan(12_500);
  });

  it("uses integer minor units and only supported currencies", () => {
    for (const r of big.requests.slice(0, 2_000)) {
      expect(Number.isSafeInteger(r.amount_minor)).toBe(true);
      expect(["USD", "GBP", "EUR", "BRL", "INR", "GHS"]).toContain(r.currency);
    }
  });

  it("applies demand events: the Black-Friday-like day has more traffic than a normal Friday", () => {
    const s = computeStats(big, NOVACOMMERCE_WORLD_V1);
    expect(s.requests_per_day["2026-11-27"]!).toBeGreaterThan(
      2 * s.requests_per_day["2026-11-20"]!,
    );
  });

  it("psp_token credentials are bound to exactly their issuing provider", () => {
    const psp = big.credentials.filter((c) => c.token_type === "psp_token");
    expect(psp.length).toBeGreaterThan(0);
    for (const c of psp) expect(c.compatible_providers).toEqual([c.token_provider]);
  });

  it("repeat customers make multiple purchases with persistent synthetic IDs", () => {
    const s = computeStats(big, NOVACOMMERCE_WORLD_V1);
    expect(s.distinct_customers_transacting).toBeLessThan(s.request_count);
  });
});

describe("world v2: issuer-local time of day", () => {
  const v2 = generatePopulation({
    seed: 42,
    world: NOVACOMMERCE_WORLD_V2,
    merchant: NOVACOMMERCE_V1,
    fx: SYNTHETIC_FX_V1,
    requestCount: 20_000,
  });

  it("v1 remains byte-for-byte reproducible (M1 dataset hash)", () => {
    const v1 = generatePopulation({
      seed: 42,
      world: NOVACOMMERCE_WORLD_V1,
      merchant: NOVACOMMERCE_V1,
      fx: SYNTHETIC_FX_V1,
    });
    expect(sha256(toCsv(v1.requests, CSV_COLUMNS))).toBe(
      "e4a3019fbdc29811ad59891b5d59b6ec025734a78eeb7549971f3e1a8387936c",
    );
  });

  it("passes validation and apportions the country mix exactly", () => {
    expect(validatePopulation(v2, NOVACOMMERCE_WORLD_V2).errors).toEqual([]);
    const s = computeStats(v2, NOVACOMMERCE_WORLD_V2);
    expect(s.issuer_country_share).toEqual({
      BR: 0.1,
      DE: 0.15,
      GB: 0.2,
      GH: 0.05,
      IN: 0.1,
      US: 0.4,
    });
  });

  it("each country peaks at its own local evening (UTC peak hour shifts by offset)", () => {
    const peakUtcHour = (country: string) => {
      const hist = new Array(24).fill(0);
      for (const r of v2.requests.filter((x) => x.issuer_country === country)) {
        hist[new Date(r.created_at).getUTCHours()]++;
      }
      return hist.indexOf(Math.max(...hist));
    };
    // Profile peaks at local 19:00. IN (+5.5) -> ~13–14 UTC; US (−6) -> ~01 UTC; GB (0) -> 19.
    expect([13, 14]).toContain(peakUtcHour("IN"));
    expect([0, 1, 2]).toContain(peakUtcHour("US"));
    expect([18, 19, 20]).toContain(peakUtcHour("GB"));
  });

  it("customers transact only in their home country's traffic stream", () => {
    const home = new Map(v2.customers.map((c) => [c.customer_id, c.home_country]));
    for (const r of v2.requests.slice(0, 3_000))
      expect(home.get(r.customer_id)).toBe(r.issuer_country);
  });
});
