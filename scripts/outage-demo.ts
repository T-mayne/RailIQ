/**
 * Outage demonstration from real records (spec §14 demo, M6 decision D):
 *   npm run demo:outage
 *
 * Replays scenario `psp_a_outage` (PSP A hard down 14:00–16:00 virtual time) through the REAL
 * payment service (routing, retry, breakers, recovery) on an in-memory store, once per arm,
 * with identical payment ids, credentials and amounts in every arm. Every number in the report
 * is computed afterwards from the stored decisions, attempts, payments and breaker events.
 * Nothing is hard-coded; the spec's 60/25/15 traffic split is illustrative only.
 *
 * This is a scripted comparison of one scenario and seed, not the M8 experiment framework
 * (no repetitions, no confidence intervals).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createPaymentService } from "../lib/api/payments-api.ts";
import { generateTestApiKey } from "../lib/api/keys.ts";
import { VirtualClock } from "../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import {
  DEFAULT_LATENCY_PATH,
  DEFAULT_MODEL_PATH,
  loadLatencyFile,
  loadModelFile,
} from "../lib/estimation/model-file.ts";
import { BREAKER_V1 } from "../lib/health/breaker.ts";
import { HealthMonitor } from "../lib/health/monitor.ts";
import type { ProviderId } from "../lib/payments/types.ts";
import { policyIdFor, type PolicyDraft } from "../lib/policies/policy.ts";
import { PRICING_BOOK_V1 } from "../lib/pricing/agreements.ts";
import { rngFor } from "../lib/random/seeded.ts";
import { MemoryPaymentStore } from "../lib/store/memory.ts";
import type { Scope } from "../lib/store/types.ts";
import { HiddenWorld } from "../simulator/hidden/world.ts";
import { SimulatedProcessor } from "../simulator/processor-behaviors/simulated-processor.ts";
import { localWorldPopulation, LOCAL_WORLD } from "../simulator/runtime/local-world.ts";
import { SCENARIOS } from "../simulator/scenarios/library.ts";

const SCENARIO = SCENARIOS.psp_a_outage;
const WINDOW = SCENARIO.windows![0]!;
const START = "2026-11-12T13:50:00.000Z";
const END = "2026-11-12T16:20:00.000Z";
const RATE_PER_MIN = 60;
const SEED = "outage_demo.v1";
const SCOPE: Scope = { merchant_id: NOVACOMMERCE_V1.merchant_id, environment: "simulation" };
const PSPS: ProviderId[] = ["psp_a", "psp_b", "psp_c"];

interface Arm {
  id: string;
  label: string;
  policy: PolicyDraft;
  breaker: boolean;
}
const base = {
  margin_bps: NOVACOMMERCE_V1.contribution_margin_bps,
  allowed_processors: PSPS,
  processor_rules: [],
  notes: null,
};
const ARMS: Arm[] = [
  {
    id: "static_no_failover",
    label: "Static primary, no failover, no breaker",
    policy: { ...base, strategy: "static_primary", retry_budget: 0 },
    breaker: false,
  },
  {
    id: "static_failover",
    label: "Static + basic failover, no breaker",
    policy: { ...base, strategy: "static_failover", retry_budget: 1 },
    breaker: false,
  },
  {
    id: "static_failover_breaker",
    label: "Static + failover + circuit breaker",
    policy: { ...base, strategy: "static_failover", retry_budget: 1 },
    breaker: true,
  },
  {
    id: "contribution_breaker",
    label: "Expected contribution + failover + circuit breaker",
    policy: { ...base, strategy: "expected_contribution", retry_budget: 1 },
    breaker: true,
  },
];

const pop = localWorldPopulation();
const active = pop.credentials.filter((c) => c.status === "active");
const model = loadModelFile(DEFAULT_MODEL_PATH, NOVACOMMERCE_V1.no_history_approval_probability!);
const latency = loadLatencyFile(DEFAULT_LATENCY_PATH);
const startMs = Date.parse(START);
const total = Math.round(((Date.parse(END) - startMs) / 60_000) * RATE_PER_MIN);
const traffic = Array.from({ length: total }, (_, i) => {
  const r = rngFor(SEED, "payment", i);
  const cred = active[r.int(0, active.length - 1)]!;
  return {
    payment_id: `pay_demo_${String(i).padStart(6, "0")}`,
    at_ms: startMs + Math.floor((i * 60_000) / RATE_PER_MIN),
    credential_id: cred.credential_id,
    amount_minor: r.int(1_000, 30_000),
  };
});

async function runArm(arm: Arm) {
  const clock = new VirtualClock(START);
  const store = new MemoryPaymentStore();
  const key = generateTestApiKey();
  store.addApiKey(key.hash, { ...SCOPE, key_id: "key_demo", prefix: key.prefix });
  for (const c of active)
    store.addCredential(SCOPE, {
      credential_id: c.credential_id,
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
    });
  await store.insertPolicy({
    ...arm.policy,
    ...SCOPE,
    policy_id: policyIdFor(SCOPE, 1),
    version: 1,
    status: "active",
    based_on: null,
    created_by: "demo",
    created_at: START,
    activated_by: "demo",
    activated_at: START,
    archived_at: null,
  });
  const world = new HiddenWorld({ ...SCENARIO, injections: {} }, LOCAL_WORLD.fx, pop.credentials);
  const processors = Object.fromEntries(
    PSPS.map((id) => [id, new SimulatedProcessor({ providerId: id, world, clock })]),
  );
  const health = arm.breaker
    ? new HealthMonitor(clock, BREAKER_V1, (p) => `acct_nova_${p}`)
    : undefined;
  let n = 0;
  const queue = traffic.map((t) => t.payment_id);
  const service = createPaymentService({
    store,
    processors,
    registry: CAPABILITY_REGISTRY_V1,
    pricing: PRICING_BOOK_V1,
    fx: SYNTHETIC_FX_V1,
    model,
    latency,
    preferenceFor: () => NOVACOMMERCE_V1.processor_preference,
    marginBpsFor: () => NOVACOMMERCE_V1.contribution_margin_bps,
    clock,
    newId: (prefix) => (prefix === "pay" ? queue.shift()! : `${prefix}_${(++n).toString(36)}`),
    ...(health ? { health } : {}),
  });
  const http: Record<number, number> = {};
  let nextTick = startMs + 60_000;
  for (const t of traffic) {
    while (nextTick <= t.at_ms) {
      clock.advanceTo(new Date(nextTick).toISOString());
      await service.tick();
      nextTick += 60_000;
    }
    clock.advanceTo(new Date(t.at_ms).toISOString());
    const res = await service.handle(
      new Request("http://demo/api/v1/payments", {
        method: "POST",
        headers: {
          authorization: `Bearer ${key.key}`,
          "content-type": "application/json",
          "idempotency-key": t.payment_id,
        },
        body: JSON.stringify({
          order_id: `order_${t.payment_id}`,
          amount_minor: t.amount_minor,
          currency: "USD",
          credential_id: t.credential_id,
        }),
      }),
    );
    http[res.status] = (http[res.status] ?? 0) + 1;
  }
  // Let recovery finish outstanding unknowns (queue backoff) after traffic stops.
  for (let i = 0; i < 40; i++) {
    clock.advance(60_000);
    await service.tick();
  }
  return { arm, store, http };
}

const inWindow = (iso: string) => iso >= WINDOW.start && iso < WINDOW.end;
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "—");
const fmtMin = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(0)} s`);

async function analyse({ arm, store, http }: Awaited<ReturnType<typeof runArm>>) {
  const buckets = new Map<string, Record<string, number>>(); // 10-minute traffic share of first attempts
  const phase = { before: { n: 0, auth: 0 }, during: { n: 0, auth: 0 }, after: { n: 0, auth: 0 } };
  let aAttemptsDuring = 0;
  let aFailuresDuring = 0;
  let retries = 0;
  let noRoute = 0;
  let unknownEnd = 0;
  let unknownEver = 0;
  let latSumDuring = 0;
  for (const t of traffic) {
    const p = (await store.getPayment(SCOPE, t.payment_id))!;
    const atIso = new Date(t.at_ms).toISOString();
    const ph = atIso < WINDOW.start ? phase.before : inWindow(atIso) ? phase.during : phase.after;
    ph.n++;
    const authorized = ["authorized", "captured"].includes(p.status);
    if (authorized) ph.auth++;
    if (p.status === "unknown") unknownEnd++;
    if (p.failure_reason === "no_healthy_route") noRoute++;
    const attempts = await store.listAttempts(SCOPE, t.payment_id);
    if (attempts.length > 1) retries++;
    const events = await store.listPaymentEvents(SCOPE, t.payment_id);
    if (events.some((e) => e.new_status === "unknown")) unknownEver++;
    for (const a of attempts) {
      if (a.processor_id === "psp_a" && inWindow(a.created_at)) {
        aAttemptsDuring++;
        if (a.status !== "authorized") aFailuresDuring++;
      }
    }
    if (inWindow(atIso)) latSumDuring += attempts.reduce((s, a) => s + (a.latency_ms ?? 0), 0);
    const first = attempts.find((a) => a.attempt_index === 1);
    const b = atIso.slice(0, 15) + "0";
    const row = buckets.get(b) ?? { total: 0, psp_a: 0, psp_b: 0, psp_c: 0, none: 0 };
    row.total!++;
    row[first ? first.processor_id : "none"]!++;
    buckets.set(b, row);
  }
  const allBreaker = (await store.listBreakerEvents(10_000)).reverse();
  const other = allBreaker.filter((e) => e.processor_id !== "psp_a");
  const breaker = allBreaker.filter((e) => e.processor_id === "psp_a");
  const firstOpen = breaker.find((e) => e.to === "open");
  const closedAfter = breaker.find((e) => e.to === "closed" && e.occurred_at >= WINDOW.end);
  return {
    arm: arm.id,
    label: arm.label,
    http,
    phases: phase,
    a_attempts_during_outage: aAttemptsDuring,
    a_failed_attempts_during_outage: aFailuresDuring,
    payments_with_retry: retries,
    no_healthy_route: noRoute,
    became_unknown: unknownEver,
    unknown_at_end: unknownEnd,
    mean_attempt_latency_ms_during: phase.during.n
      ? Math.round(latSumDuring / phase.during.n)
      : null,
    detection_ms: firstOpen ? Date.parse(firstOpen.occurred_at) - Date.parse(WINDOW.start) : null,
    reclose_ms: closedAfter ? Date.parse(closedAfter.occurred_at) - Date.parse(WINDOW.end) : null,
    other_breaker_transitions: other.map(
      (e) => `${e.occurred_at.slice(11, 19)} ${e.scope} ${e.from}->${e.to} (${e.reason})`,
    ),
    breaker_transitions: breaker.map(
      (e) => `${e.occurred_at.slice(11, 19)} ${e.scope} ${e.from}->${e.to} (${e.reason})`,
    ),
    traffic_10min: [...buckets.entries()].map(([b, r]) => ({
      bucket: b.slice(11, 16),
      total: r.total!,
      psp_a: r.psp_a!,
      psp_b: r.psp_b!,
      psp_c: r.psp_c!,
      none: r.none!,
    })),
  };
}

const t0 = Date.now();
const results = [];
for (const arm of ARMS) {
  const run = await runArm(arm);
  results.push(await analyse(run));
  console.log(`${arm.id}: done (${((Date.now() - t0) / 1000).toFixed(1)} s elapsed)`);
}

const lines: string[] = [];
lines.push("# Outage demonstration (M6)", "");
lines.push(
  `> Generated by \`npm run demo:outage\` from stored records. Scenario \`${SCENARIO.version}\` (seed ${SCENARIO.seed}): PSP A hard outage ${WINDOW.start.slice(11, 16)}–${WINDOW.end.slice(11, 16)} UTC virtual time. Traffic ${START.slice(11, 16)}–${END.slice(11, 16)}, ${RATE_PER_MIN}/min, ${total} payments per arm (same ids, credentials and amounts in every arm; traffic seed \`${SEED}\`). Breaker config \`${BREAKER_V1.version}\`. Model \`${model.model_version}\`. One scenario, one seed: a demonstration, not a statistical result.`,
  "",
);
lines.push("## Summary", "");
lines.push(
  "| Arm | Approval before | Approval during outage | Approval after | A attempts during outage (failed) | Payments retried | No healthy route (503) | Became unknown / unknown at end | Mean provider time per payment during outage | Breaker detection | Breaker re-closed after outage end |",
);
lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of results)
  lines.push(
    `| ${r.label} | ${pct(r.phases.before.auth, r.phases.before.n)} | ${pct(r.phases.during.auth, r.phases.during.n)} | ${pct(r.phases.after.auth, r.phases.after.n)} | ${r.a_attempts_during_outage} (${r.a_failed_attempts_during_outage}) | ${r.payments_with_retry} | ${r.no_healthy_route} | ${r.became_unknown} / ${r.unknown_at_end} | ${r.mean_attempt_latency_ms_during ?? "—"} ms | ${fmtMin(r.detection_ms)} | ${fmtMin(r.reclose_ms)} |`,
  );
lines.push(
  "",
  "Approval = payments authorized ÷ payments created in that phase. Provider time = sum of simulated attempt latencies.",
  "",
);
for (const r of results) {
  lines.push(`## ${r.label}`, "");
  lines.push(`HTTP responses: ${JSON.stringify(r.http)}`, "");
  if (r.breaker_transitions.length) {
    lines.push("Breaker transitions for PSP A:", "");
    for (const t of r.breaker_transitions) lines.push(`- ${t}`);
    lines.push("");
  }
  if (r.other_breaker_transitions.length) {
    lines.push(
      "Breaker transitions for PSP B / PSP C (baseline noise, not the scripted outage):",
      "",
    );
    for (const t of r.other_breaker_transitions) lines.push(`- ${t}`);
    lines.push("");
  }
  lines.push("First-attempt traffic share per 10 minutes (from routing decisions):", "");
  lines.push(
    "| Start | Payments | PSP A | PSP B | PSP C | No attempt |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const b of r.traffic_10min)
    lines.push(
      `| ${b.bucket} | ${b.total} | ${pct(b.psp_a!, b.total!)} | ${pct(b.psp_b!, b.total!)} | ${pct(b.psp_c!, b.total!)} | ${pct(b.none!, b.total!)} |`,
    );
  lines.push("");
}
mkdirSync("docs/reports", { recursive: true });
writeFileSync("docs/reports/OUTAGE_DEMO_M6.md", lines.join("\n") + "\n");
writeFileSync(
  "docs/reports/outage-demo-m6.json",
  JSON.stringify(
    { scenario: SCENARIO.version, seed: SEED, breaker: BREAKER_V1, total, results },
    null,
    2,
  ) + "\n",
);
console.log("wrote docs/reports/OUTAGE_DEMO_M6.md and outage-demo-m6.json");
