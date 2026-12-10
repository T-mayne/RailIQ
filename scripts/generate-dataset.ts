/**
 * Generate the seeded synthetic NovaCommerce population and export CSV + metadata.
 *
 *   npm run generate                     # seed 42, 100,000 requests
 *   npm run generate -- --seed 7 --count 10000
 *   npm run generate -- --world v1           # reproduce the M1 (UTC-profile) dataset
 *
 * Output goes to data/generated/<run>/ (git-ignored): payments.csv, credentials.csv,
 * customers.csv, metadata.json. Generation is validated before anything is written.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { NOVACOMMERCE_WORLD_V1, NOVACOMMERCE_WORLD_V2 } from "../simulator/config/world.ts";
import {
  CSV_COLUMNS,
  datasetMetadata,
  generatePopulation,
  toCsv,
  validatePopulation,
} from "../simulator/generators/population.ts";

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = Number(process.argv[i + 1]);
  if (!Number.isSafeInteger(v) || v <= 0) throw new Error(`--${name} must be a positive integer`);
  return v;
}

const worldArg = process.argv.includes("--world")
  ? process.argv[process.argv.indexOf("--world") + 1]
  : "v2";
const WORLDS = { v1: NOVACOMMERCE_WORLD_V1, v2: NOVACOMMERCE_WORLD_V2 } as const;
if (worldArg !== "v1" && worldArg !== "v2") throw new Error("--world must be v1 or v2");
const WORLD = WORLDS[worldArg];
const seed = arg("seed", 42);
const count = arg("count", WORLD.request_count);
const started = performance.now();

const pop = generatePopulation({
  seed,
  world: WORLD,
  merchant: NOVACOMMERCE_V1,
  fx: SYNTHETIC_FX_V1,
  requestCount: count,
});
const validation = validatePopulation(pop, WORLD);
if (!validation.ok) {
  console.error("Validation failed:", validation.errors);
  process.exit(1);
}

const paymentsCsv = toCsv(pop.requests, CSV_COLUMNS);
const credentialsCsv = toCsv(
  pop.credentials.map((c) => ({ ...c, compatible_providers: c.compatible_providers.join("|") })),
  [
    "credential_id",
    "customer_id",
    "issuer_id",
    "issuer_name",
    "issuer_country",
    "card_network",
    "funding_type",
    "token_type",
    "token_provider",
    "status",
    "compatible_providers",
    "supports_authentication",
  ],
);
const customersCsv = toCsv(pop.customers, [
  "customer_id",
  "merchant_id",
  "home_country",
  "created_at",
]);
const metadata = {
  ...datasetMetadata(pop, WORLD, paymentsCsv),
  generated_in_ms: Math.round(performance.now() - started),
};

const dir = join("data", "generated", `${WORLD.config_version}_seed${seed}_n${count}`);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "payments.csv"), paymentsCsv);
writeFileSync(join(dir, "credentials.csv"), credentialsCsv);
writeFileSync(join(dir, "customers.csv"), customersCsv);
writeFileSync(join(dir, "metadata.json"), JSON.stringify(metadata, null, 2) + "\n");

console.log(JSON.stringify({ output_dir: dir, validation: "passed", ...metadata }, null, 2));
