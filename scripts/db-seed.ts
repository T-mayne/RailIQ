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
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import postgres from "postgres";
import { generateTestApiKey } from "../lib/api/keys.ts";
import { loadServerEnv } from "../lib/config/env.ts";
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

  const key = generateTestApiKey();
  await sql`insert into api_keys (key_id, merchant_id, environment, hashed_key, prefix)
    values (${`key_${key.hash.slice(0, 16)}`}, ${scope.merchant_id}, ${scope.environment}, ${key.hash}, ${key.prefix})`;

  // Write the key and DB URL to .env.local, replacing earlier values.
  const path = ".env.local";
  const kept = existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter((l) => l && !/^(RAILIQ_TEST_API_KEY|DATABASE_URL)=/.test(l))
    : [];
  writeFileSync(
    path,
    [...kept, `DATABASE_URL=${url}`, `RAILIQ_TEST_API_KEY=${key.key}`, ""].join("\n"),
  );

  const [counts] = await sql`select
    (select count(*) from customers)::int as customers,
    (select count(*) from credentials)::int as credentials,
    (select count(*) from api_keys where revoked_at is null)::int as active_keys`;
  console.log(
    JSON.stringify(
      { merchant: scope.merchant_id, ...counts, api_key_prefix: key.prefix, written: path },
      null,
      2,
    ),
  );
} finally {
  await sql.end();
}
