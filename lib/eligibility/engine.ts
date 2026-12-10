import { convertMinor, type FxSnapshot } from "../money/fx.ts";
import type { CurrencyCode } from "../money/currency.ts";
import type { CountryCode, ProviderId } from "../payments/types.ts";
import type { CredentialRow } from "../store/types.ts";
import type { CapabilityRegistry, CaptureMethod, Channel } from "./registry.ts";

/**
 * Eligibility engine (spec §10, §12 step 2). Pure: same inputs, same answer.
 * Runs BEFORE any scoring; an excluded processor is never scored or called.
 * Mandatory rules here cannot be disabled by any routing policy (ELIG-04).
 */

/** Issuer countries where strong customer authentication must be available (public rule). */
export const SCA_REQUIRED_ISSUER_COUNTRIES: readonly CountryCode[] = ["GB", "DE"];

export type ExclusionReason =
  | "credential_expired"
  | "no_merchant_account"
  | "account_paused"
  | "currency_not_supported"
  | "currency_not_enabled"
  | "network_not_supported"
  | "network_not_enabled"
  | "token_type_not_enabled"
  | "credential_not_portable"
  | "issuer_country_not_served"
  | "amount_out_of_range"
  | "channel_not_enabled"
  | "capture_method_not_enabled"
  | "authentication_required_not_supported"
  | "not_allowed_by_policy"
  | "health_blocked";

export interface EligibilityInput {
  merchant_id: string;
  amount_minor: number;
  currency: CurrencyCode;
  channel: Channel;
  capture_method: CaptureMethod;
  credential: CredentialRow;
  /** Processors the active policy allows, in preference order (M3/M4: static preference). */
  allowed: ProviderId[];
}

export interface EligibleCandidate {
  processor_id: ProviderId;
  account_id: string;
}

export interface Exclusion {
  processor_id: ProviderId;
  account_id: string | null;
  reason: ExclusionReason;
}

export interface EligibilityResult {
  registry_version: string;
  amount_usd_minor: number;
  eligible: EligibleCandidate[];
  excluded: Exclusion[];
}

export interface EligibilityDeps {
  registry: CapabilityRegistry;
  fx: FxSnapshot;
  /** Health / circuit-breaker gate (M6). Defaults to allow. */
  healthAllows?: (processor: ProviderId) => boolean;
}

export function evaluateEligibility(
  input: EligibilityInput,
  deps: EligibilityDeps,
): EligibilityResult {
  const { registry, fx } = deps;
  const c = input.credential;
  const amountUsd = convertMinor(input.amount_minor, input.currency, "USD", fx);
  const eligible: EligibleCandidate[] = [];
  const excluded: Exclusion[] = [];
  const allProcessors = Object.keys(registry.processors) as ProviderId[];

  for (const pid of allProcessors) {
    const account =
      registry.accounts.find(
        (a) => a.processor_id === pid && a.merchant_id === input.merchant_id,
      ) ?? null;
    const exclude = (reason: ExclusionReason) =>
      excluded.push({ processor_id: pid, account_id: account?.account_id ?? null, reason });
    // Mandatory credential rule first: an expired card is never sent anywhere.
    if (c.status !== "active") {
      exclude("credential_expired");
      continue;
    }
    if (!account) {
      exclude("no_merchant_account");
      continue;
    }
    const g = registry.processors[pid];
    const reason: ExclusionReason | null = !input.allowed.includes(pid)
      ? "not_allowed_by_policy"
      : account.status !== "active"
        ? "account_paused"
        : !g.currencies.includes(input.currency)
          ? "currency_not_supported"
          : !account.currencies.includes(input.currency)
            ? "currency_not_enabled"
            : !g.networks.includes(c.card_network)
              ? "network_not_supported"
              : !account.networks.includes(c.card_network)
                ? "network_not_enabled"
                : !account.token_types.includes(c.token_type)
                  ? "token_type_not_enabled"
                  : !c.compatible_providers.includes(pid) ||
                      (c.token_type === "psp_token" && c.token_provider !== pid)
                    ? "credential_not_portable"
                    : account.issuer_countries !== null &&
                        !account.issuer_countries.includes(c.issuer_country)
                      ? "issuer_country_not_served"
                      : amountUsd < account.min_amount_usd_minor ||
                          amountUsd > account.max_amount_usd_minor
                        ? "amount_out_of_range"
                        : !account.channels.includes(input.channel)
                          ? "channel_not_enabled"
                          : !account.capture_methods.includes(input.capture_method)
                            ? "capture_method_not_enabled"
                            : SCA_REQUIRED_ISSUER_COUNTRIES.includes(c.issuer_country) &&
                                !account.authentication_enabled
                              ? "authentication_required_not_supported"
                              : deps.healthAllows && !deps.healthAllows(pid)
                                ? "health_blocked"
                                : null;
    if (reason) exclude(reason);
    else eligible.push({ processor_id: pid, account_id: account.account_id });
  }
  // Present eligible candidates in the policy's preference order (deterministic).
  eligible.sort(
    (a, b) => input.allowed.indexOf(a.processor_id) - input.allowed.indexOf(b.processor_id),
  );
  return { registry_version: registry.version, amount_usd_minor: amountUsd, eligible, excluded };
}

/** Only the pre-route credential metadata the router may see (CRED-03). */
export function preRouteMetadata(c: CredentialRow) {
  return {
    credential_id: c.credential_id,
    issuer_country: c.issuer_country,
    card_network: c.card_network,
    funding_type: c.funding_type,
    token_type: c.token_type,
    token_provider: c.token_provider,
    status: c.status,
    compatible_providers: [...c.compatible_providers],
    supports_authentication: c.supports_authentication,
  };
}
