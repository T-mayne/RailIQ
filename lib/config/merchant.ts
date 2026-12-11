import { z } from "zod";
import type { FxSnapshot } from "../money/fx.ts";
import { CountryCode, ProviderId } from "../payments/types.ts";

/**
 * Router-visible merchant configuration. Versioned: any change produces a new version id;
 * historical records keep the version they were produced under (engineering rule 8).
 * All values are HYPOTHETICAL assumptions, not measured data.
 */
export const MerchantConfig = z.object({
  config_version: z.string(),
  merchant_id: z.string(),
  name: z.string(),
  merchant_country: CountryCode,
  reporting_currency: z.literal("USD"),
  /** Pre-processing-fee contribution margin, in basis points (3000 = 30%). */
  contribution_margin_bps: z.number().int().min(0).max(10_000),
  /** Designated processor preference (static routing / tie context). */
  processor_preference: z.array(ProviderId).min(1),
  /** Merchant-approved approval probability used when a route has no history (M4). */
  no_history_approval_probability: z.number().min(0).max(1).optional(),
});
export type MerchantConfig = z.infer<typeof MerchantConfig>;

export const NOVACOMMERCE_V1: MerchantConfig = MerchantConfig.parse({
  config_version: "novacommerce.merchant.v1",
  merchant_id: "merchant_nova",
  name: "NovaCommerce (fictional)",
  merchant_country: "US",
  reporting_currency: "USD",
  contribution_margin_bps: 3000,
  processor_preference: ["psp_a", "psp_b", "psp_c"],
  no_history_approval_probability: 0.9,
});

/**
 * Synthetic FX snapshot (units of currency per 1 USD, scaled 1e8).
 * Round illustrative numbers chosen for readability. NOT market rates.
 */
export const SYNTHETIC_FX_V1: FxSnapshot = Object.freeze({
  id: "fx_synthetic_2026_11_v1",
  base: "USD",
  as_of: "2026-11-01T00:00:00.000Z",
  source: "synthetic",
  rates_e8: Object.freeze({
    GBP: 79_000_000n, // 0.79
    EUR: 92_000_000n, // 0.92
    BRL: 580_000_000n, // 5.80
    INR: 8_400_000_000n, // 84.00
    GHS: 1_550_000_000n, // 15.50
    JPY: 15_000_000_000n, // 150
    KWD: 30_700_000n, // 0.307
  }),
});
