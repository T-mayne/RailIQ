import type { CurrencyCode } from "../money/currency.ts";
import type { CardNetwork, ProviderId } from "../payments/types.ts";

/**
 * Router-visible processor account configuration (spec §07/§10). This is what a merchant
 * knows from its own contracts and onboarding: which currencies and networks each account
 * is enabled for. It is deliberately separate from the simulator's hidden behaviour, which
 * RailIQ never reads. Version-stamped so routing decisions can cite it.
 *
 * M3 uses only the capability fields for a static, no-failover route. Full eligibility
 * (amount limits, regions, account status, authentication) arrives in M4.
 */
export interface ProcessorAccountConfig {
  processor_id: ProviderId;
  enabled: boolean;
  currencies: CurrencyCode[];
  networks: CardNetwork[];
}

export const PROCESSOR_ACCOUNTS_VERSION = "novacommerce.processor_accounts.v1";

export const PROCESSOR_ACCOUNTS_V1: Record<ProviderId, ProcessorAccountConfig> = {
  psp_a: {
    processor_id: "psp_a",
    enabled: true,
    currencies: ["USD", "GBP", "EUR", "BRL"],
    networks: ["visa", "mastercard", "amex"],
  },
  psp_b: {
    processor_id: "psp_b",
    enabled: true,
    currencies: ["USD", "GBP", "EUR", "BRL", "INR"],
    networks: ["visa", "mastercard", "amex"],
  },
  psp_c: {
    processor_id: "psp_c",
    enabled: true,
    currencies: ["USD", "GBP", "EUR"],
    networks: ["visa", "mastercard"],
  },
};
