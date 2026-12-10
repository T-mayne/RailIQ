import type { CapabilityRegistry } from "../eligibility/registry.ts";
import type { PaymentStore, Scope } from "../store/types.ts";
import { policyIdFor, validatePolicy, type RoutingPolicyRow } from "./policy.ts";

/**
 * Routing policy lifecycle (M5 rules, shared by the CLI and the M7b console API).
 *
 * - Versions are immutable. A draft is created with the next version number; nothing about an
 *   existing version is ever edited.
 * - Activation archives the current active version and activates a draft atomically, and is
 *   audited by the store in the same transaction.
 * - Rollback never re-activates an archived row: it creates a NEW version copied from the old
 *   one (`based_on` records the source) and activates that, so history stays linear.
 * - Payments already created keep the version they were pinned to.
 */
export class PolicyError extends Error {
  constructor(
    readonly code: "validation_error" | "policy_not_found" | "invalid_state",
    message: string,
    readonly problems: string[] = [],
  ) {
    super(message);
  }
}

export async function createPolicyDraft(
  store: PaymentStore,
  registry: CapabilityRegistry,
  scope: Scope,
  input: unknown,
  actor: string,
  at: string,
  basedOn: string | null = null,
): Promise<RoutingPolicyRow> {
  const { policy, problems } = validatePolicy(input, registry);
  if (!policy) throw new PolicyError("validation_error", "Invalid policy", problems);
  const version = Math.max(0, ...(await store.listPolicies(scope)).map((p) => p.version)) + 1;
  const row: RoutingPolicyRow = {
    ...policy,
    ...scope,
    policy_id: policyIdFor(scope, version),
    version,
    status: "draft",
    based_on: basedOn,
    created_by: actor,
    created_at: at,
    activated_by: null,
    activated_at: null,
    archived_at: null,
  };
  await store.insertPolicy(row);
  return row;
}

export async function activatePolicyVersion(
  store: PaymentStore,
  scope: Scope,
  policyId: string,
  actor: string,
  at: string,
): Promise<{ activated: string; archived: string | null }> {
  const target = await store.getPolicy(scope, policyId);
  if (!target) throw new PolicyError("policy_not_found", `No policy ${policyId}`);
  if (target.status !== "draft")
    throw new PolicyError(
      "invalid_state",
      `Only a draft can be activated (${policyId} is ${target.status})`,
    );
  const { archived } = await store.activatePolicy(scope, policyId, actor, at);
  return { activated: policyId, archived };
}

export async function rollbackPolicy(
  store: PaymentStore,
  registry: CapabilityRegistry,
  scope: Scope,
  toPolicyId: string,
  actor: string,
  at: string,
): Promise<{ activated: string; archived: string | null; copy_of: string }> {
  const src = await store.getPolicy(scope, toPolicyId);
  if (!src) throw new PolicyError("policy_not_found", `No policy ${toPolicyId}`);
  if (src.status === "active")
    throw new PolicyError("invalid_state", `${toPolicyId} is already active`);
  const { strategy, margin_bps, allowed_processors, processor_rules, retry_budget } = src;
  const row = await createPolicyDraft(
    store,
    registry,
    scope,
    {
      strategy,
      margin_bps,
      allowed_processors,
      processor_rules,
      retry_budget,
      notes: `rollback to ${src.policy_id}`,
    },
    actor,
    at,
    src.policy_id,
  );
  const r = await activatePolicyVersion(store, scope, row.policy_id, actor, at);
  return { ...r, copy_of: src.policy_id };
}
