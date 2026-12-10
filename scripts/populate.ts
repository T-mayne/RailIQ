/**
 * Fill the LOCAL dev database with realistic synthetic traffic through the real payment
 * service (M7, decision E). Everything is tagged with a run id; dashboards can scope to it.
 *
 *   npm run populate -- [--payments 20000] [--scenario psp_a_outage] [--seed 42]
 *                       [--start 2026-11-12T00:00:00.000Z] [--days 1]
 *
 * Same arguments = same run id = refused the second time (reproducible, never duplicated).
 */
import { parseArgs } from "node:util";
import postgres from "postgres";
import { generateTestApiKey } from "../lib/api/keys.ts";
import {
  DEFAULT_LATENCY_PATH,
  DEFAULT_MODEL_PATH,
  loadLatencyFile,
  loadModelFile,
} from "../lib/estimation/model-file.ts";
import { NOVACOMMERCE_V1 } from "../lib/config/merchant.ts";
import { PostgresPaymentStore } from "../lib/store/postgres.ts";
import { SCENARIOS } from "../simulator/scenarios/library.ts";
import { readEnvLocal } from "./env-local.ts";
import { populate } from "./populate-core.ts";

const { values } = parseArgs({
  options: {
    payments: { type: "string", default: "20000" },
    scenario: { type: "string", default: "psp_a_outage" },
    seed: { type: "string", default: "42" },
    start: { type: "string", default: "2026-11-12T00:00:00.000Z" },
    days: { type: "string", default: "1" },
    capture: { type: "string", default: "0.9" },
  },
});
if (!(values.scenario! in SCENARIOS))
  throw new Error(`unknown scenario; one of ${Object.keys(SCENARIOS).join(", ")}`);
const payments = Number(values.payments);
if (!Number.isInteger(payments) || payments < 1 || payments > 200_000)
  throw new Error("--payments must be 1..200000");

const env = readEnvLocal();
if (!env.DATABASE_URL) throw new Error("DATABASE_URL missing; run `npm run db:seed` first");
const store = PostgresPaymentStore.connect(env.DATABASE_URL, { max: 4 });
const scope = { merchant_id: NOVACOMMERCE_V1.merchant_id, environment: "simulation" } as const;
// A throwaway synthetic key for this run (hashed in the DB, revoked afterwards).
const key = generateTestApiKey();
const keyId = `key_${key.hash.slice(0, 16)}`;
const sql = postgres(env.DATABASE_URL, { max: 1, onnotice: () => {} });
await sql`insert into api_keys (key_id, merchant_id, environment, hashed_key, prefix)
  values (${keyId}, ${scope.merchant_id}, ${scope.environment}, ${key.hash}, ${key.prefix})`;
const t0 = Date.now();
try {
  const result = await populate({
    store,
    scope,
    apiKey: key.key,
    model: loadModelFile(DEFAULT_MODEL_PATH, NOVACOMMERCE_V1.no_history_approval_probability!),
    latency: loadLatencyFile(DEFAULT_LATENCY_PATH),
    scenario: values.scenario as keyof typeof SCENARIOS,
    seed: Number(values.seed),
    payments,
    start: new Date(values.start!).toISOString(),
    days: Number(values.days),
    capture_share: Number(values.capture),
    authentication_completion: 0.8,
    log: (m) => console.log(`${m} (${((Date.now() - t0) / 1000).toFixed(0)} s)`),
  });
  console.log(
    JSON.stringify({ ...result, seconds: Math.round((Date.now() - t0) / 1000) }, null, 2),
  );
} finally {
  await sql`update api_keys set revoked_at = now() where key_id = ${keyId}`;
  await store.close();
  await sql.end();
}
