import { z } from "zod";
import type { CapabilityRegistry } from "../eligibility/registry.ts";
import { convertMinor, type FxSnapshot } from "../money/fx.ts";
import type { CurrencyCode } from "../money/currency.ts";
import { CardNetwork, CountryCode, ProviderId } from "../payments/types.ts";
import { STRATEGIES, type Strategy } from "../routing/strategies.ts";
import type { CredentialRow, Scope } from "../store/types.ts";

/**
 * Routing policies (spec §12 "Policy design", ROUTE-05). A policy chooses ONE strategy and
 * may narrow — never widen — what eligibility allows. Mandatory protections (expired
 * credential, PSP-token portability, authentication region) live in the eligibility engine and
 * have no policy field, so no policy can disable them (unknown fields are rejected).
 *
 * Versions are immutable once created. Lifecycle: draft → active → archived. Rollback is a new
 * version copied from an old one, then activated; history is never edited.
 */
export const ProcessorRule = z
  .object({
    processor_id: ProviderId,
    deny_issuer_countries: z.array(CountryCode).min(1).optional(),
    deny_networks: z.array(CardNetwork).min(1).optional(),
    max_amount_usd_minor: z.number().int().positive().optional(),
  })
  .strict();
export type ProcessorRule = z.infer<typeof ProcessorRule>;

export const PolicyDraft = z
  .object({
    strategy: z.enum(STRATEGIES),
    margin_bps: z.number().int().min(0).max(10_000),
    allowed_processors: z.array(ProviderId).min(1),
    processor_rules: z.array(ProcessorRule).default([]),
    /** V1: at most one additional authorization attempt. */
    retry_budget: z.union([z.literal(0), z.literal(1)]),
    notes: z.string().max(500).nullable().default(null),
  })
  .strict();
export type PolicyDraft = z.infer<typeof PolicyDraft>;

export type PolicyStatus = "draft" | "active" | "archived";

export interface RoutingPolicyRow extends PolicyDraft {
  policy_id: string;
  merchant_id: string;
  environment: Scope["environment"];
  version: number;
  status: PolicyStatus;
  based_on: string | null;
  created_by: string;
  created_at: string;
  activated_by: string | null;
  activated_at: string | null;
  archived_at: string | null;
}

export const policyIdFor = (scope: Scope, version: number) =>
  `pol_${scope.merchant_id}_${scope.environment}_v${version}`;

/** Validate a draft against the capability registry. Returns problems (empty = valid). */
export function validatePolicy(
  input: unknown,
  registry: CapabilityRegistry,
): { policy: PolicyDraft | null; problems: string[] } {
  const parsed = PolicyDraft.safeParse(input);
  if (!parsed.success) {
    return {
      policy: null,
      problems: parsed.error.issues.map((i) => `${i.path.join(".") || "policy"}: ${i.message}`),
    };
  }
  const p = parsed.data;
  const problems: string[] = [];
  const known = Object.keys(registry.processors);
  for (const id of p.allowed_processors)
    if (!known.includes(id)) problems.push(`allowed_processors: unknown processor ${id}`);
  if (new Set(p.allowed_processors).size !== p.allowed_processors.length)
    problems.push("allowed_processors: duplicates");
  for (const r of p.processor_rules) {
    if (!p.allowed_processors.includes(r.processor_id))
      problems.push(`processor_rules: ${r.processor_id} is not an allowed processor`);
    if (!r.deny_issuer_countries && !r.deny_networks && r.max_amount_usd_minor === undefined) {
      problems.push(`processor_rules: rule for ${r.processor_id} restricts nothing`);
    }
  }
  if (p.strategy === "static_primary" && p.retry_budget !== 0)
    problems.push("static_primary is the no-failover benchmark: retry_budget must be 0");
  if (p.strategy === "static_failover" && p.retry_budget !== 1)
    problems.push("static_failover requires retry_budget 1");
  return { policy: problems.length ? null : p, problems };
}

/** Processors this policy restricts for this payment, with the rule that applied. */
export function policyRestrictions(
  policy: Pick<PolicyDraft, "processor_rules">,
  credential: Pick<CredentialRow, "issuer_country" | "card_network">,
  amount: { amount_minor: number; currency: CurrencyCode },
  fx: FxSnapshot,
): Map<ProviderId, string> {
  const out = new Map<ProviderId, string>();
  const usd = convertMinor(amount.amount_minor, amount.currency, "USD", fx);
  for (const r of policy.processor_rules) {
    if (r.deny_issuer_countries?.includes(credential.issuer_country))
      out.set(r.processor_id, "policy_denies_issuer_country");
    else if (r.deny_networks?.includes(credential.card_network))
      out.set(r.processor_id, "policy_denies_network");
    else if (r.max_amount_usd_minor !== undefined && usd > r.max_amount_usd_minor)
      out.set(r.processor_id, "policy_amount_limit");
  }
  return out;
}

/** Used only when a merchant has no active policy (documented; recorded in every decision). */
export function builtinDefaultPolicy(
  scope: Scope,
  preference: ProviderId[],
  marginBps: number,
  at: string,
): RoutingPolicyRow {
  return {
    policy_id: "builtin_default",
    ...scope,
    version: 0,
    status: "active",
    strategy: "expected_contribution",
    margin_bps: marginBps,
    allowed_processors: [...preference],
    processor_rules: [],
    retry_budget: 1,
    notes: "Built-in default: no active merchant policy",
    based_on: null,
    created_by: "system",
    created_at: at,
    activated_by: "system",
    activated_at: at,
    archived_at: null,
  };
}

export type { Strategy };
