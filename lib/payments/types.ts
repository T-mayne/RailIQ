import { z } from "zod";
import { CURRENCY_CODES, MAX_AMOUNT_MINOR, type CurrencyCode } from "../money/currency.ts";

/**
 * Canonical, router-visible domain types. Everything in this file is information RailIQ
 * may legitimately know BEFORE routing. Hidden simulator state (latent issuer conditions,
 * true approval probabilities, unchosen-route outcomes) is deliberately absent.
 */

export const CountryCode = z.enum(["US", "GB", "DE", "BR", "IN", "GH"]);
export type CountryCode = z.infer<typeof CountryCode>;

export const CardNetwork = z.enum(["visa", "mastercard", "amex"]);
export type CardNetwork = z.infer<typeof CardNetwork>;

export const FundingType = z.enum(["credit", "debit", "prepaid"]);
export type FundingType = z.infer<typeof FundingType>;

export const Currency = z.enum(CURRENCY_CODES as [CurrencyCode, ...CurrencyCode[]]);

/**
 * Token types (synthetic). Portability is a commercial/technical arrangement, not a given:
 *  - network_token: synthetic network token, usable by any provider enabled for that network
 *  - vault_token:   synthetic RailIQ-vault reference forwarded to compatible providers
 *  - psp_token:     a provider-specific token; usable ONLY at the provider that issued it
 */
export const TokenType = z.enum(["network_token", "vault_token", "psp_token"]);
export type TokenType = z.infer<typeof TokenType>;

export const ProviderId = z.enum(["psp_a", "psp_b", "psp_c"]);
export type ProviderId = z.infer<typeof ProviderId>;

export const TransactionType = z.enum(["customer_initiated"]);
export const Channel = z.enum(["ecommerce"]);

const SyntheticId = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_[0-9a-z_]+$`), `must look like ${prefix}_...`);

export const SyntheticCustomer = z.object({
  customer_id: SyntheticId("cus"),
  merchant_id: SyntheticId("merchant"),
  home_country: CountryCode,
  created_at: z.iso.datetime(),
});
export type SyntheticCustomer = z.infer<typeof SyntheticCustomer>;

/** Synthetic credential metadata. Contains NO card number, CVV or expiry date. */
export const SyntheticCredential = z.object({
  credential_id: SyntheticId("cred"),
  customer_id: SyntheticId("cus"),
  issuer_id: SyntheticId("iss"),
  issuer_name: z.string().startsWith("Synthetic "),
  issuer_country: CountryCode,
  card_network: CardNetwork,
  funding_type: FundingType,
  token_type: TokenType,
  /** For psp_token only: the provider that issued it. */
  token_provider: ProviderId.nullable(),
  /** Observable, pre-route status (e.g. merchant knows a card on file expired). */
  status: z.enum(["active", "expired"]),
  compatible_providers: z.array(ProviderId).min(1),
  /** Whether the credential/issuer context supports strong customer authentication (synthetic). */
  supports_authentication: z.boolean(),
});
export type SyntheticCredential = z.infer<typeof SyntheticCredential>;

/** Canonical internal payment request (Section 05 sample). */
export const PaymentRequest = z.object({
  payment_id: SyntheticId("pay"),
  merchant_id: SyntheticId("merchant"),
  customer_id: SyntheticId("cus"),
  credential_id: SyntheticId("cred"),
  amount_minor: z.number().int().positive().max(MAX_AMOUNT_MINOR),
  currency: Currency,
  merchant_country: CountryCode,
  issuer_country: CountryCode,
  card_network: CardNetwork,
  funding_type: FundingType,
  transaction_type: TransactionType,
  channel: Channel,
  created_at: z.iso.datetime(),
  /** Reference-currency (USD) value at the synthetic FX snapshot, for reporting only. */
  amount_reporting_minor: z.number().int().positive(),
  reporting_currency: z.literal("USD"),
  fx_snapshot_id: z.string(),
});
export type PaymentRequest = z.infer<typeof PaymentRequest>;
