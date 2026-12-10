import type { CurrencyCode } from "../money/currency.ts";
import type { CardNetwork, CountryCode, ProviderId, TokenType } from "../payments/types.ts";

/**
 * Capability registry (spec §07/§10, ELIG-01/02). Explicit, versioned CONFIGURATION — never a
 * prediction, and never read from the simulator. Two layers are kept distinct on purpose:
 *
 *  - ProcessorCapability: what the provider supports globally (its public documentation).
 *  - ProcessorAccount:   what THIS merchant's account with that provider has enabled.
 *
 * An account may never enable something its provider does not support (validated).
 * All values are hypothetical.
 */
export type CaptureMethod = "manual" | "automatic";
export type Channel = "ecommerce";

export interface ProcessorCapability {
  processor_id: ProviderId;
  currencies: CurrencyCode[];
  networks: CardNetwork[];
  token_types: TokenType[];
  supports_authentication: boolean;
  capture_methods: CaptureMethod[];
  channels: Channel[];
}

export interface ProcessorAccount {
  account_id: string;
  processor_id: ProviderId;
  merchant_id: string;
  status: "active" | "paused";
  currencies: CurrencyCode[];
  networks: CardNetwork[];
  token_types: TokenType[];
  /** Country of the acquiring entity; issuers elsewhere are cross-border. */
  acquiring_country: CountryCode;
  /** Issuer countries this account may serve; null = all. */
  issuer_countries: CountryCode[] | null;
  /** Inclusive limits in USD-equivalent minor units (converted with the stored FX snapshot). */
  min_amount_usd_minor: number;
  max_amount_usd_minor: number;
  channels: Channel[];
  capture_methods: CaptureMethod[];
  authentication_enabled: boolean;
}

export interface CapabilityRegistry {
  version: string;
  processors: Record<ProviderId, ProcessorCapability>;
  accounts: ProcessorAccount[];
}

const ALL_TOKENS: TokenType[] = ["network_token", "vault_token", "psp_token"];

export const CAPABILITY_REGISTRY_V1: CapabilityRegistry = {
  version: "novacommerce.capabilities.v1",
  processors: {
    psp_a: {
      processor_id: "psp_a",
      currencies: ["USD", "GBP", "EUR", "BRL"],
      networks: ["visa", "mastercard", "amex"],
      token_types: ALL_TOKENS,
      supports_authentication: true,
      capture_methods: ["manual", "automatic"],
      channels: ["ecommerce"],
    },
    psp_b: {
      processor_id: "psp_b",
      currencies: ["USD", "GBP", "EUR", "BRL", "INR"],
      networks: ["visa", "mastercard", "amex"],
      token_types: ALL_TOKENS,
      supports_authentication: true,
      capture_methods: ["manual", "automatic"],
      channels: ["ecommerce"],
    },
    psp_c: {
      // Globally C also supports BRL, but NovaCommerce's account is not enabled for it:
      // the global-vs-merchant distinction the spec asks to keep explicit.
      processor_id: "psp_c",
      currencies: ["USD", "GBP", "EUR", "BRL"],
      networks: ["visa", "mastercard"],
      token_types: ALL_TOKENS,
      supports_authentication: true,
      capture_methods: ["manual", "automatic"],
      channels: ["ecommerce"],
    },
  },
  accounts: [
    {
      account_id: "acct_nova_psp_a",
      processor_id: "psp_a",
      merchant_id: "merchant_nova",
      status: "active",
      currencies: ["USD", "GBP", "EUR", "BRL"],
      networks: ["visa", "mastercard", "amex"],
      token_types: ALL_TOKENS,
      acquiring_country: "US",
      issuer_countries: null,
      min_amount_usd_minor: 50,
      max_amount_usd_minor: 1_000_000,
      channels: ["ecommerce"],
      capture_methods: ["manual", "automatic"],
      authentication_enabled: true,
    },
    {
      account_id: "acct_nova_psp_b",
      processor_id: "psp_b",
      merchant_id: "merchant_nova",
      status: "active",
      currencies: ["USD", "GBP", "EUR", "BRL", "INR"],
      networks: ["visa", "mastercard", "amex"],
      token_types: ALL_TOKENS,
      acquiring_country: "US",
      issuer_countries: null,
      min_amount_usd_minor: 50,
      max_amount_usd_minor: 1_000_000,
      channels: ["ecommerce"],
      capture_methods: ["manual", "automatic"],
      authentication_enabled: true,
    },
    {
      account_id: "acct_nova_psp_c",
      processor_id: "psp_c",
      merchant_id: "merchant_nova",
      status: "active",
      currencies: ["USD", "GBP", "EUR"],
      networks: ["visa", "mastercard"],
      token_types: ALL_TOKENS,
      acquiring_country: "US",
      issuer_countries: null,
      min_amount_usd_minor: 50,
      // Contract restriction (hypothetical): C's account is capped at $1,000 per payment.
      max_amount_usd_minor: 100_000,
      channels: ["ecommerce"],
      capture_methods: ["manual", "automatic"],
      authentication_enabled: true,
    },
  ],
};

/** Throws if any account enables something its provider does not globally support. */
export function validateRegistry(r: CapabilityRegistry): void {
  const problems: string[] = [];
  for (const a of r.accounts) {
    const g = r.processors[a.processor_id];
    const extra = (name: string, enabled: readonly string[], global: readonly string[]) => {
      for (const x of enabled)
        if (!global.includes(x))
          problems.push(`${a.account_id}: ${name} ${x} not supported by ${a.processor_id}`);
    };
    extra("currency", a.currencies, g.currencies);
    extra("network", a.networks, g.networks);
    extra("token type", a.token_types, g.token_types);
    extra("capture method", a.capture_methods, g.capture_methods);
    extra("channel", a.channels, g.channels);
    if (a.authentication_enabled && !g.supports_authentication)
      problems.push(`${a.account_id}: authentication not supported`);
    if (a.min_amount_usd_minor > a.max_amount_usd_minor)
      problems.push(`${a.account_id}: min > max`);
  }
  if (problems.length)
    throw new Error(`Invalid capability registry ${r.version}: ${problems.join("; ")}`);
}

validateRegistry(CAPABILITY_REGISTRY_V1);
