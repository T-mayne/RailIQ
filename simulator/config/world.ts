import { createHash } from "node:crypto";
import { z } from "zod";
import { CardNetwork, CountryCode, FundingType } from "../../lib/payments/types.ts";

/**
 * Synthetic world configuration for the NovaCommerce traffic generator (Section 05).
 *
 * Every number here is a configurable SIMULATION ASSUMPTION, not a real market statistic.
 * Country/issuer/card-mix correlations are invented for experimentation. No protected
 * traits are modeled or inferred.
 */

const Weights = <K extends z.ZodType<string>>(key: K) => z.record(key, z.number().nonnegative());

export const AmountBucket = z.object({
  label: z.string(),
  /** Inclusive lower bound, USD cents. */
  min_minor: z.number().int().positive(),
  /** Exclusive upper bound, USD cents. Buckets must not overlap. */
  max_minor: z.number().int().positive(),
  weight: z.number().positive(),
});

export const WorldConfig = z.object({
  config_version: z.string(),
  merchant_id: z.string(),
  scenario_start: z.iso.datetime(),
  scenario_days: z.number().int().positive(),
  request_count: z.number().int().positive(),
  customer_count: z.number().int().positive(),
  /** Probability a customer has a second credential on file. */
  second_credential_rate: z.number().min(0).max(1),
  /** Share of purchases made by the "repeat" (top 20%) customers. Pareto-style skew. */
  repeat_customer_share: z.number().min(0).max(1),
  issuer_country_weights: Weights(CountryCode),
  network_weights_by_country: z.record(CountryCode, Weights(CardNetwork)),
  funding_weights_by_country: z.record(CountryCode, Weights(FundingType)),
  /** Probability the merchant presents the issuer's local currency (else USD). */
  local_currency_presentment: z.record(CountryCode, z.number().min(0).max(1)),
  local_currency: z.record(CountryCode, z.string()),
  issuers_per_country: z.number().int().min(1).max(26),
  token_type_weights: z.object({
    network_token: z.number().nonnegative(),
    vault_token: z.number().nonnegative(),
    psp_token: z.number().nonnegative(),
  }),
  expired_credential_rate: z.number().min(0).max(1),
  authentication_capable_rate_by_country: z.record(CountryCode, z.number().min(0).max(1)),
  amount_buckets: z.array(AmountBucket).min(1),
  /**
   * utc_global (v1): hour-of-day profile evaluated in UTC for all traffic.
   * issuer_local (v2+): evaluated in each issuer country's local time (utc_offset_hours).
   * Optional so the v1 config object (and its hash) is unchanged.
   */
  diurnal_mode: z.enum(["utc_global", "issuer_local"]).optional(),
  /** Representative standard-time UTC offset per country (single zone per country assumed). */
  utc_offset_hours: z.record(CountryCode, z.number().min(-12).max(14)).optional(),
  /** Relative traffic intensity by hour of day (24 values). */
  hourly_intensity: z.array(z.number().positive()).length(24),
  /** Relative traffic intensity by day of week, Sunday=0 (7 values). */
  weekday_intensity: z.array(z.number().positive()).length(7),
  /** Demand events: multiplicative intensity over [start, end). */
  demand_events: z.array(
    z.object({
      name: z.string(),
      start: z.iso.datetime(),
      end: z.iso.datetime(),
      multiplier: z.number().positive(),
    }),
  ),
});
export type WorldConfig = z.infer<typeof WorldConfig>;

export const NOVACOMMERCE_WORLD_V1: WorldConfig = WorldConfig.parse({
  config_version: "novacommerce.world.v1",
  merchant_id: "merchant_nova",
  scenario_start: "2026-11-01T00:00:00.000Z",
  scenario_days: 30,
  request_count: 100_000,
  customer_count: 40_000,
  second_credential_rate: 0.15,
  repeat_customer_share: 0.5,
  issuer_country_weights: { US: 40, GB: 20, DE: 15, BR: 10, IN: 10, GH: 5 },
  network_weights_by_country: {
    US: { visa: 55, mastercard: 30, amex: 15 },
    GB: { visa: 45, mastercard: 50, amex: 5 },
    DE: { visa: 50, mastercard: 47, amex: 3 },
    BR: { visa: 40, mastercard: 58, amex: 2 },
    IN: { visa: 60, mastercard: 38, amex: 2 },
    GH: { visa: 45, mastercard: 55, amex: 0 },
  },
  funding_weights_by_country: {
    US: { credit: 60, debit: 35, prepaid: 5 },
    GB: { credit: 40, debit: 55, prepaid: 5 },
    DE: { credit: 30, debit: 65, prepaid: 5 },
    BR: { credit: 65, debit: 30, prepaid: 5 },
    IN: { credit: 35, debit: 55, prepaid: 10 },
    GH: { credit: 25, debit: 60, prepaid: 15 },
  },
  local_currency_presentment: { US: 1, GB: 0.8, DE: 0.85, BR: 0.7, IN: 0.6, GH: 0.5 },
  local_currency: { US: "USD", GB: "GBP", DE: "EUR", BR: "BRL", IN: "INR", GH: "GHS" },
  issuers_per_country: 4,
  token_type_weights: { network_token: 55, vault_token: 35, psp_token: 10 },
  expired_credential_rate: 0.01,
  authentication_capable_rate_by_country: {
    US: 0.7,
    GB: 0.97,
    DE: 0.97,
    BR: 0.8,
    IN: 0.95,
    GH: 0.6,
  },
  // Section 05 illustrative distribution. Bounds are [min, max) in USD cents, non-overlapping.
  amount_buckets: [
    { label: "$5–25", min_minor: 500, max_minor: 2500, weight: 17 },
    { label: "$25–50", min_minor: 2500, max_minor: 5000, weight: 26 },
    { label: "$50–100", min_minor: 5000, max_minor: 10000, weight: 30 },
    { label: "$100–250", min_minor: 10000, max_minor: 25000, weight: 20 },
    { label: "$250–500", min_minor: 25000, max_minor: 50000, weight: 5 },
    { label: "$500–1,500", min_minor: 50000, max_minor: 150000, weight: 2 },
  ],
  // UTC-hour profile: overnight trough, daytime plateau, evening peak (illustrative).
  hourly_intensity: [
    0.35, 0.25, 0.2, 0.18, 0.2, 0.3, 0.5, 0.75, 0.95, 1.05, 1.1, 1.15, 1.2, 1.2, 1.15, 1.15, 1.2,
    1.3, 1.45, 1.55, 1.5, 1.3, 0.95, 0.6,
  ],
  weekday_intensity: [1.1, 0.9, 0.9, 0.95, 1.0, 1.1, 1.2],
  demand_events: [
    {
      name: "black_friday_like_spike",
      start: "2026-11-27T00:00:00.000Z",
      end: "2026-11-28T00:00:00.000Z",
      multiplier: 3.0,
    },
    {
      name: "cyber_monday_like_promo",
      start: "2026-11-30T00:00:00.000Z",
      end: "2026-12-01T00:00:00.000Z",
      multiplier: 2.0,
    },
    {
      name: "low_volume_maintenance_window",
      start: "2026-11-10T02:00:00.000Z",
      end: "2026-11-10T06:00:00.000Z",
      multiplier: 0.3,
    },
  ],
});

/**
 * v2: same assumptions as v1, but traffic follows each issuer country's LOCAL time of day
 * (closes the M1 simplification). Representative single offsets (standard time, no DST):
 * US −6 (population-weighted midpoint), GB 0, DE +1, BR −3, IN +5.5, GH 0.
 */
export const NOVACOMMERCE_WORLD_V2: WorldConfig = WorldConfig.parse({
  ...NOVACOMMERCE_WORLD_V1,
  config_version: "novacommerce.world.v2",
  diurnal_mode: "issuer_local",
  utc_offset_hours: { US: -6, GB: 0, DE: 1, BR: -3, IN: 5.5, GH: 0 },
});

/** Current default world for new datasets and runs. v1 remains reproducible. */
export const NOVACOMMERCE_WORLD_CURRENT = NOVACOMMERCE_WORLD_V2;

/** Stable hash of a config, recorded in dataset metadata for reproducibility. */
export function configHash(config: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(config, (_k, v) => (typeof v === "bigint" ? v.toString() : v)))
    .digest("hex")
    .slice(0, 16);
}
