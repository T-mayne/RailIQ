/**
 * M8 experiment CLI (spec §18).
 *
 *   npm run experiment -- list
 *   npm run experiment -- run <key|all> [--no-store]   # reference definitions from the catalog
 *   npm run experiment -- verify <key>                 # re-run and compare with the stored result
 *
 * `run` stores results in the LOCAL dev database (definition, manifest, per-arm metrics) and
 * writes docs/reports/experiments/<key>.{md,json,csv}. The same definition is stored once; a
 * changed definition has a new id. Nothing here touches a real provider.
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOVACOMMERCE_V1 } from "../lib/config/merchant.ts";
import {
  DEFAULT_LATENCY_PATH,
  DEFAULT_MODEL_PATH,
  loadLatencyFile,
  loadModelFile,
} from "../lib/estimation/model-file.ts";
import { REFERENCE_EXPERIMENTS } from "../lib/experiments/catalog.ts";
import { canonicalJson, experimentIdFor } from "../lib/experiments/definition.ts";
import { PostgresPaymentStore } from "../lib/store/postgres.ts";
import type { Scope } from "../lib/store/types.ts";
import { readEnvLocal } from "./env-local.ts";
import { runAndStore, runExperiment, type RunnerDeps } from "./experiment-core.ts";
import { renderCsv, renderReport } from "./experiment-report.ts";

const OUT = "docs/reports/experiments";
const SCOPE: Scope = { merchant_id: NOVACOMMERCE_V1.merchant_id, environment: "simulation" };
const [cmd, target, ...rest] = process.argv.slice(2);
const noStore = rest.includes("--no-store");

/** SHA-256 over every source file that can affect results (identifies uncommitted code too). */
function sourceSha256(): string {
  const h = createHash("sha256");
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
    );
  for (const f of ["lib", "simulator", "scripts"].flatMap(walk).sort())
    h.update(f).update("\0").update(readFileSync(f)).update("\0");
  return h.digest("hex");
}

function software() {
  const source_sha256 = sourceSha256();
  try {
    const commit = execSync("git rev-parse --short=12 HEAD", { encoding: "utf8" }).trim();
    const dirty = execSync("git status --porcelain", { encoding: "utf8" }).trim().length > 0;
    return { commit, dirty, source_sha256 };
  } catch {
    return { commit: "unknown", dirty: true, source_sha256 };
  }
}

const deps = (): RunnerDeps => {
  const t0 = Date.now();
  return {
    model: loadModelFile(DEFAULT_MODEL_PATH, NOVACOMMERCE_V1.no_history_approval_probability!),
    latency: loadLatencyFile(DEFAULT_LATENCY_PATH),
    software: software(),
    log: (m) => console.log(`  ${m} (${((Date.now() - t0) / 1000).toFixed(0)} s total)`),
  };
};

function keysFor(t: string | undefined): string[] {
  if (t === "all") return Object.keys(REFERENCE_EXPERIMENTS);
  if (!t || !(t in REFERENCE_EXPERIMENTS))
    throw new Error(
      `unknown experiment; one of: all, ${Object.keys(REFERENCE_EXPERIMENTS).join(", ")}`,
    );
  return [t];
}

if (cmd === "list") {
  for (const [k, d] of Object.entries(REFERENCE_EXPERIMENTS))
    console.log(
      `${k.padEnd(18)} ${experimentIdFor(d)}  ${d.population.size} × ${d.seeds.length} seeds × ${d.arms.length} arms  ${d.title}`,
    );
} else if (cmd === "run") {
  const env = readEnvLocal();
  const store =
    noStore || !env.DATABASE_URL
      ? null
      : PostgresPaymentStore.connect(env.DATABASE_URL, { max: 2 });
  if (!noStore && !store)
    throw new Error("DATABASE_URL missing; run `npm run db:seed` or pass --no-store");
  mkdirSync(OUT, { recursive: true });
  try {
    for (const key of keysFor(target)) {
      const def = REFERENCE_EXPERIMENTS[key]!;
      console.log(`${key}: ${experimentIdFor(def)}`);
      const t0 = Date.now();
      const result = store
        ? await runAndStore(def, deps(), {
            store,
            scope: SCOPE,
            kind: "reference",
            createdBy: "cli:npm run experiment",
          })
        : await runExperiment(def, deps());
      const command = `npm run experiment -- run ${key}`;
      writeFileSync(`${OUT}/${key}.md`, renderReport(result, command));
      writeFileSync(`${OUT}/${key}.json`, JSON.stringify(result, null, 2) + "\n");
      writeFileSync(`${OUT}/${key}.csv`, renderCsv(result));
      console.log(
        `  done in ${((Date.now() - t0) / 1000).toFixed(0)} s → ${OUT}/${key}.md${store ? " (stored)" : ""}`,
      );
    }
  } finally {
    await store?.close();
  }
} else if (cmd === "verify") {
  const env = readEnvLocal();
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL missing");
  const store = PostgresPaymentStore.connect(env.DATABASE_URL, { max: 2 });
  try {
    let mismatches = 0;
    for (const key of keysFor(target)) {
      const def = REFERENCE_EXPERIMENTS[key]!;
      const id = experimentIdFor(def);
      const stored = await store.listExperimentArms(SCOPE, id);
      if (!stored.length) {
        console.log(`${key}: nothing stored for ${id}`);
        mismatches++;
        continue;
      }
      const fresh = await runExperiment(def, deps());
      for (const a of fresh.arms)
        for (const s of a.per_seed) {
          const old = stored.find((x) => x.arm_id === a.arm_id && x.seed === s.seed);
          const same =
            old !== undefined &&
            old.population_sha256 === s.population_sha256 &&
            // jsonb reorders keys: compare canonical (key-sorted) JSON, value for value
            canonicalJson(old.metrics) === canonicalJson(JSON.parse(JSON.stringify(s.metrics)));
          if (!same) mismatches++;
          console.log(`${key} ${a.arm_id} seed ${s.seed}: ${same ? "identical" : "DIFFERENT"}`);
        }
    }
    console.log(mismatches ? `${mismatches} mismatch(es)` : "all identical");
    process.exitCode = mismatches ? 1 : 0;
  } finally {
    await store.close();
  }
} else {
  console.log("usage: npm run experiment -- list | run <key|all> [--no-store] | verify <key|all>");
  process.exitCode = 1;
}
