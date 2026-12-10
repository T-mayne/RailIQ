/**
 * Routing policy lifecycle for the seeded local merchant (M5).
 *
 *   npm run policy -- list
 *   npm run policy -- create --strategy least_cost --retry 1 [--margin 3000] [--allowed psp_a,psp_b] [--rules rules.json] [--notes "..."]
 *   npm run policy -- activate --id pol_merchant_nova_simulation_v2
 *   npm run policy -- rollback --to pol_merchant_nova_simulation_v1
 *
 * Policies are versioned and immutable: "rollback" creates and activates a NEW version copied
 * from an old one (based_on records the source). Activation is audited and archives the
 * previously active version. A running server picks the change up on the next payment;
 * payments already created keep the version they were pinned to.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { NOVACOMMERCE_V1 } from "../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import { policyIdFor, validatePolicy, type RoutingPolicyRow } from "../lib/policies/policy.ts";
import { PostgresPaymentStore } from "../lib/store/postgres.ts";
import type { Scope } from "../lib/store/types.ts";
import { readEnvLocal } from "./env-local.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    strategy: { type: "string" },
    retry: { type: "string" },
    margin: { type: "string" },
    allowed: { type: "string" },
    rules: { type: "string" },
    notes: { type: "string" },
    id: { type: "string" },
    to: { type: "string" },
    actor: { type: "string", default: "cli" },
  },
});
const scope: Scope = { merchant_id: NOVACOMMERCE_V1.merchant_id, environment: "simulation" };
const store = PostgresPaymentStore.connect(readEnvLocal().DATABASE_URL!, { max: 1 });
const now = () => new Date().toISOString();
const show = (p: RoutingPolicyRow) =>
  `${p.status.padEnd(8)} ${p.policy_id}  ${p.strategy} retry=${p.retry_budget} margin=${p.margin_bps}bps allowed=${p.allowed_processors.join(",")}` +
  (p.processor_rules.length ? ` rules=${JSON.stringify(p.processor_rules)}` : "") +
  (p.based_on ? ` based_on=${p.based_on}` : "");

async function create(input: unknown, based_on: string | null): Promise<RoutingPolicyRow> {
  const { policy, problems } = validatePolicy(input, CAPABILITY_REGISTRY_V1);
  if (!policy) throw new Error(`Invalid policy:\n  - ${problems.join("\n  - ")}`);
  const version = Math.max(0, ...(await store.listPolicies(scope)).map((p) => p.version)) + 1;
  const row: RoutingPolicyRow = {
    ...policy,
    ...scope,
    policy_id: policyIdFor(scope, version),
    version,
    status: "draft",
    based_on,
    created_by: values.actor!,
    created_at: now(),
    activated_by: null,
    activated_at: null,
    archived_at: null,
  };
  await store.insertPolicy(row);
  return row;
}

try {
  const cmd = positionals[0];
  if (cmd === "list") {
    const all = await store.listPolicies(scope);
    if (!all.length)
      console.log("No policies; the built-in default (expected_contribution, retry 1) applies.");
    for (const p of all) console.log(show(p));
  } else if (cmd === "create") {
    const row = await create(
      {
        strategy: values.strategy,
        retry_budget: values.retry === undefined ? undefined : Number(values.retry),
        margin_bps: Number(values.margin ?? NOVACOMMERCE_V1.contribution_margin_bps),
        allowed_processors: (
          values.allowed ?? NOVACOMMERCE_V1.processor_preference.join(",")
        ).split(","),
        processor_rules: values.rules ? JSON.parse(readFileSync(values.rules, "utf8")) : [],
        notes: values.notes ?? null,
      },
      null,
    );
    console.log(
      `created ${show(row)}\nactivate with: npm run policy -- activate --id ${row.policy_id}`,
    );
  } else if (cmd === "activate") {
    if (!values.id) throw new Error("--id required");
    const { archived } = await store.activatePolicy(scope, values.id, values.actor!, now());
    console.log(`activated ${values.id}${archived ? ` (archived ${archived})` : ""}`);
  } else if (cmd === "rollback") {
    if (!values.to) throw new Error("--to required");
    const src = await store.getPolicy(scope, values.to);
    if (!src) throw new Error(`No policy ${values.to}`);
    const { strategy, margin_bps, allowed_processors, processor_rules, retry_budget } = src;
    const row = await create(
      {
        strategy,
        margin_bps,
        allowed_processors,
        processor_rules,
        retry_budget,
        notes: `rollback to ${src.policy_id}`,
      },
      src.policy_id,
    );
    const { archived } = await store.activatePolicy(scope, row.policy_id, values.actor!, now());
    console.log(
      `rolled back: activated ${row.policy_id} (copy of ${src.policy_id})${archived ? `, archived ${archived}` : ""}`,
    );
  } else {
    throw new Error(
      "usage: npm run policy -- list|create|activate|rollback (see scripts/policy.ts)",
    );
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await store.close();
}
