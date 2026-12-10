/**
 * Seed the LOCAL Supabase Postgres with the synthetic NovaCommerce merchant, its customers and
 * credentials (world v2, seed 42 — the same world the server's simulated providers use), and
 * create one merchant test API key.
 *
 *   npm run db:start && npm run db:reset && npm run db:seed
 *
 * The API key is written to .env.local (git-ignored) and never printed in full.
 * Refuses to run against anything but localhost.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import postgres from "postgres";
import { generateTestApiKey } from "../lib/api/keys.ts";
import { DEMO_USERS, LIVE_RUN_ID } from "../lib/auth/session.ts";
import { loadServerEnv } from "../lib/config/env.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import { DEFAULT_MODEL_PATH, loadModelFile } from "../lib/estimation/model-file.ts";
import type { RoutingObservation } from "../lib/estimation/observations.ts";
import { PRICING_BOOKS } from "../lib/pricing/agreements.ts";
import { LOCAL_WORLD, localWorldPopulation } from "../simulator/runtime/local-world.ts";

const LOCAL_DEFAULT = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const env = loadServerEnv({
  ...process.env,
  DATABASE_URL: process.env.DATABASE_URL ?? LOCAL_DEFAULT,
});
const url = env.DATABASE_URL!;
const sql = postgres(url, { max: 1, onnotice: () => {} });
const scope = { merchant_id: LOCAL_WORLD.merchant.merchant_id, environment: "simulation" } as const;

try {
  const pop = localWorldPopulation();
  await sql`insert into merchants (merchant_id, name, reporting_currency, margin_bps, config_version)
    values (${scope.merchant_id}, ${LOCAL_WORLD.merchant.name}, ${LOCAL_WORLD.merchant.reporting_currency},
      ${LOCAL_WORLD.merchant.contribution_margin_bps}, ${LOCAL_WORLD.merchant.config_version})
    on conflict (merchant_id) do nothing`;

  const chunk = <T>(xs: T[], n: number) =>
    Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
  for (const part of chunk(pop.customers, 2_000)) {
    await sql`insert into customers ${sql(part.map((c) => ({ customer_id: c.customer_id, ...scope, home_country: c.home_country })))}
      on conflict (customer_id) do nothing`;
  }
  for (const part of chunk(pop.credentials, 2_000)) {
    await sql`insert into credentials ${sql(
      part.map((c) => ({
        credential_id: c.credential_id,
        ...scope,
        customer_id: c.customer_id,
        issuer_id: c.issuer_id,
        issuer_country: c.issuer_country,
        card_network: c.card_network,
        funding_type: c.funding_type,
        token_type: c.token_type,
        token_provider: c.token_provider,
        status: c.status,
        compatible_providers: c.compatible_providers,
        supports_authentication: c.supports_authentication,
      })),
    )} on conflict (credential_id) do nothing`;
  }

  // M4 configuration as actual records: capability registry, pricing books, model, observations.
  const r = CAPABILITY_REGISTRY_V1;
  for (const pr of Object.values(r.processors)) {
    await sql`insert into processors ${sql({ registry_version: r.version, ...pr })} on conflict do nothing`;
  }
  for (const a of r.accounts) {
    await sql`insert into processor_accounts ${sql({ registry_version: r.version, ...a })} on conflict do nothing`;
  }
  for (const book of Object.values(PRICING_BOOKS)) {
    for (const a of book.agreements) {
      await sql`insert into pricing_agreements ${sql({ book_version: book.book_version, ...a })} on conflict do nothing`;
    }
  }
  let observations = 0;
  let modelVersion: string | null = null;
  const obsPath = "data/generated/bootstrap/observations.jsonl";
  if (existsSync(obsPath)) {
    const rows = readFileSync(obsPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const { attempt_context: _ctx, ...o } = JSON.parse(l) as RoutingObservation;
        return { dataset: "bootstrap_2026_10", ...o };
      });
    for (const part of chunk(rows, 1_000)) {
      await sql`insert into routing_observations ${sql(part)} on conflict (observation_id) do nothing`;
    }
    observations = rows.length;
  }
  if (existsSync(DEFAULT_MODEL_PATH)) {
    const m = loadModelFile(
      DEFAULT_MODEL_PATH,
      LOCAL_WORLD.merchant.no_history_approval_probability!,
    );
    await sql`insert into model_versions (model_version, estimator, params, trained_as_of, window_from,
        window_to, training_observations, excluded_by_label, data_sha256, counts)
      values (${m.model_version}, ${m.estimator}, ${sql.json(m.params as never)}, ${m.trained_as_of},
        ${m.window.from}, ${m.window.to}, ${m.training_observations}, ${sql.json(m.excluded_by_label)},
        ${m.data_sha256}, ${sql.json(m.counts as never)})
      on conflict (model_version) do nothing`;
    modelVersion = m.model_version;
  }

  // M5: an active routing policy v1 (expected_contribution, one retry), if none exists yet.
  const [hasPolicy] = await sql`select 1 from routing_policies
    where merchant_id = ${scope.merchant_id} and environment = ${scope.environment} limit 1`;
  if (!hasPolicy) {
    const at = new Date().toISOString();
    await sql`insert into routing_policies (policy_id, merchant_id, environment, version, status,
        strategy, margin_bps, allowed_processors, processor_rules, retry_budget, notes, created_by,
        created_at, activated_by, activated_at)
      values (${`pol_${scope.merchant_id}_${scope.environment}_v1`}, ${scope.merchant_id},
        ${scope.environment}, 1, 'active', 'expected_contribution',
        ${LOCAL_WORLD.merchant.contribution_margin_bps}, ${[...LOCAL_WORLD.merchant.processor_preference]},
        '[]', 1, 'seeded default (M5)', 'db:seed', ${at}, 'db:seed', ${at})`;
  }
  // M7: the live data run (API traffic) and three synthetic demo users, one per role.
  const seededAt = new Date().toISOString();
  await sql`insert into runs (run_id, merchant_id, environment, kind, label, created_at)
    values (${LIVE_RUN_ID}, ${scope.merchant_id}, ${scope.environment}, 'live',
      'Live API traffic (local server)', ${seededAt})
    on conflict (run_id) do nothing`;
  for (const u of DEMO_USERS) {
    await sql`insert into app_users (user_id, merchant_id, environment, display_name, role, created_at)
      values (${u.user_id}, ${scope.merchant_id}, ${scope.environment}, ${u.display_name}, ${u.role}, ${seededAt})
      on conflict (user_id) do nothing`;
  }
  const sessionSecret = `sess_sim_${randomBytes(32).toString("base64url")}`;
  const adminToken = `adm_test_${randomBytes(32).toString("base64url")}`;
  const webhookSecret = `whsec_sim_${randomBytes(32).toString("base64url")}`;

  const key = generateTestApiKey();
  await sql`insert into api_keys (key_id, merchant_id, environment, hashed_key, prefix)
    values (${`key_${key.hash.slice(0, 16)}`}, ${scope.merchant_id}, ${scope.environment}, ${key.hash}, ${key.prefix})`;

  // Write the key and DB URL to .env.local, replacing earlier values.
  const path = ".env.local";
  const kept = existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(
          (l) =>
            l &&
            !/^(RAILIQ_TEST_API_KEY|RAILIQ_ADMIN_TOKEN|RAILIQ_SIM_WEBHOOK_SECRET|RAILIQ_SESSION_SECRET|DATABASE_URL)=/.test(
              l,
            ),
        )
    : [];
  writeFileSync(
    path,
    [
      ...kept,
      `DATABASE_URL=${url}`,
      `RAILIQ_TEST_API_KEY=${key.key}`,
      `RAILIQ_ADMIN_TOKEN=${adminToken}`,
      `RAILIQ_SIM_WEBHOOK_SECRET=${webhookSecret}`,
      `RAILIQ_SESSION_SECRET=${sessionSecret}`,
      "",
    ].join("\n"),
  );

  const [counts] = await sql`select
    (select count(*) from customers)::int as customers,
    (select count(*) from credentials)::int as credentials,
    (select count(*) from processor_accounts)::int as processor_accounts,
    (select count(*) from pricing_agreements)::int as pricing_agreements,
    (select count(*) from routing_observations)::int as routing_observations,
    (select count(*) from model_versions)::int as model_versions,
    (select count(*) from api_keys where revoked_at is null)::int as active_keys,
    (select count(*) from app_users)::int as demo_users,
    (select policy_id from routing_policies where status = 'active'
       and merchant_id = ${scope.merchant_id}) as active_policy`;
  console.log(
    JSON.stringify(
      {
        merchant: scope.merchant_id,
        ...counts,
        observations_file: observations,
        model: modelVersion,
        api_key_prefix: key.prefix,
        written: path,
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end();
}
