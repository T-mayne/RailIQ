/**
 * Simulator QA (milestone M2). EVALUATOR-ONLY: reads hidden parameters to check that the
 * simulated world behaves as configured. RailIQ's router never does this.
 *
 *   npm run qa:simulator            # writes docs/reports/SIMULATOR_QA_M2.md + .json
 *
 * Every number in the generated report comes from this run.
 */
import { writeFileSync } from "node:fs";
import { VirtualClock } from "../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { verifySignature, SIGNATURE_HEADER } from "../lib/events/signature.ts";
import type { AuthorizationRequest } from "../lib/processors/contract.ts";
import type { PaymentRequest, ProviderId, SyntheticCredential } from "../lib/payments/types.ts";
import { configHash, NOVACOMMERCE_WORLD_V2 } from "../simulator/config/world.ts";
import { EventDeliveryChannel } from "../simulator/events/delivery.ts";
import {
  CSV_COLUMNS,
  generatePopulation,
  sha256,
  toCsv,
} from "../simulator/generators/population.ts";
import { PROVIDER_BEHAVIOR_V1 } from "../simulator/hidden/behavior.ts";
import { HiddenWorld } from "../simulator/hidden/world.ts";
import { SimulatedProcessor } from "../simulator/processor-behaviors/simulated-processor.ts";
import { SCENARIOS } from "../simulator/scenarios/library.ts";
import type { Scenario } from "../simulator/scenarios/scenario.ts";

const SEED = 42;
const PROVIDERS: ProviderId[] = ["psp_a", "psp_b", "psp_c"];
const started = performance.now();

const pop = generatePopulation({
  seed: SEED,
  world: NOVACOMMERCE_WORLD_V2,
  merchant: NOVACOMMERCE_V1,
  fx: SYNTHETIC_FX_V1,
});
const creds = new Map(pop.credentials.map((c) => [c.credential_id, c]));
const byId = new Map(pop.requests.map((p) => [p.payment_id, p]));

function servable(p: PaymentRequest, provider: ProviderId): boolean {
  const c = creds.get(p.credential_id)!;
  const b = PROVIDER_BEHAVIOR_V1[provider];
  return (
    c.status === "active" &&
    c.compatible_providers.includes(provider) &&
    b.supported_currencies.includes(p.currency) &&
    b.supported_networks.includes(c.card_network)
  );
}

function authRequest(
  p: PaymentRequest,
  c: SyntheticCredential,
  provider: ProviderId,
): AuthorizationRequest {
  return {
    provider_operation_key: `${provider}:${p.payment_id}:auth:1`,
    merchant_reference: p.payment_id,
    attempt_id: `att_${p.payment_id.slice(4)}_${provider}`,
    amount_minor: p.amount_minor,
    currency: p.currency,
    credential: {
      credential_id: c.credential_id,
      token_type: c.token_type,
      token_provider: c.token_provider,
      card_network: c.card_network,
      issuer_country: c.issuer_country,
      funding_type: c.funding_type,
    },
    capture_method: "manual",
  };
}

const pct = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

interface RunResult {
  processor: SimulatedProcessor;
  world: HiddenWorld;
  submitted: number;
  outcomes: Record<string, number>;
  reasons: Record<string, number>;
  latencies: number[];
}

/** Submit payments to one provider in arrival order on a virtual clock. */
async function run(
  scenario: Scenario,
  provider: ProviderId,
  payments: PaymentRequest[],
): Promise<RunResult> {
  const clock = new VirtualClock(payments[0]?.created_at ?? "2026-11-01T00:00:00.000Z");
  const world = new HiddenWorld(scenario, SYNTHETIC_FX_V1, pop.credentials);
  const processor = new SimulatedProcessor({ providerId: provider, world, clock });
  const outcomes: Record<string, number> = {};
  const reasons: Record<string, number> = {};
  const latencies: number[] = [];
  for (const p of payments) {
    clock.advanceTo(p.created_at);
    const r = await processor.authorize(authRequest(p, creds.get(p.credential_id)!, provider));
    outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
    if ("normalized_reason" in r)
      reasons[r.normalized_reason] = (reasons[r.normalized_reason] ?? 0) + 1;
    if (r.outcome !== "unknown") latencies.push(r.latency_ms);
  }
  return { processor, world, submitted: payments.length, outcomes, reasons, latencies };
}

/**
 * Calibration on provider TRUTH (evaluator access): among issuer-decided attempts
 * (approved or issuer-declined; technical, capability and requires_action excluded),
 * compare observed approval with the mean hidden target for the same attempts.
 */
function calibrate(
  result: RunResult,
  provider: ProviderId,
  filter: (p: PaymentRequest) => boolean = () => true,
) {
  const seg = new Map<
    string,
    { n: number; approved: number; expected: number; variance: number }
  >();
  const ISSUER_CODES = new Set([
    "05_do_not_honor",
    "51_insufficient_funds",
    "59_suspected_fraud",
    "R1_do_not_try_again",
    "14_invalid_account",
    "62_restricted_card",
    "54_expired_card",
  ]);
  for (const rec of result.processor.inspectAll()) {
    const p = byId.get(rec.merchant_reference)!;
    if (!filter(p)) continue;
    const approved = rec.status === "authorized" || rec.status === "captured";
    const issuerDeclined = rec.status === "declined" && ISSUER_CODES.has(rec.raw_code);
    if (!approved && !issuerDeclined) continue;
    const c = creds.get(p.credential_id)!;
    const target = result.world.targetApproval(
      c,
      provider,
      p.amount_minor,
      p.currency,
      new Date(rec.created_at),
    );
    const key = `${c.issuer_country}:${c.card_network}`;
    const s = seg.get(key) ?? { n: 0, approved: 0, expected: 0, variance: 0 };
    s.n += 1;
    s.approved += approved ? 1 : 0;
    s.expected += target;
    s.variance += target * (1 - target);
    seg.set(key, s);
  }
  return [...seg.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([segment, s]) => {
      const observed = s.approved / s.n;
      const expected = s.expected / s.n;
      const se = Math.sqrt(s.variance) / s.n;
      const z = se > 0 ? (observed - expected) / se : 0;
      return {
        segment,
        n: s.n,
        observed: r4(observed),
        expected: r4(expected),
        z: Math.round(z * 100) / 100,
        flag: Math.abs(z) > 3,
      };
    });
}

const inWindow = (p: PaymentRequest, start: string, end: string) =>
  p.created_at >= start && p.created_at < end;
const onDay = (day: string) => pop.requests.filter((p) => p.created_at.startsWith(day));

// ------------------------------------------------------------------ 1. normal, all providers
const normal: Record<string, unknown> = {};
const calibration: Record<string, ReturnType<typeof calibrate>> = {};
for (const provider of PROVIDERS) {
  const payments = pop.requests.filter((p) => servable(p, provider));
  const r = await run(SCENARIOS.normal, provider, payments);
  calibration[provider] = calibrate(r, provider);
  const b = PROVIDER_BEHAVIOR_V1[provider];
  normal[provider] = {
    servable_requests: payments.length,
    not_servable_requests: pop.requests.length - payments.length,
    outcomes: r.outcomes,
    reasons: r.reasons,
    technical_failure_rate: r4((r.reasons["confirmed_technical_failure"] ?? 0) / r.submitted),
    configured_technical_error_rate: b.technical_error_rate,
    unknown_rate: r4((r.outcomes["unknown"] ?? 0) / r.submitted),
    latency_ms: {
      p50: pct(r.latencies, 0.5),
      p95: pct(r.latencies, 0.95),
      p99: pct(r.latencies, 0.99),
      configured_median: b.latency_median_ms,
    },
  };
}

// ------------------------------------------------------------------ 2. scenarios
const scenarios: Record<string, unknown> = {};

{
  // Outage window on PSP A
  const day = onDay("2026-11-12").filter((p) => servable(p, "psp_a"));
  const r = await run(SCENARIOS.psp_a_outage, "psp_a", day);
  const recs = r.processor.inspectAll();
  const unavailable = (inside: boolean) =>
    recs.filter(
      (x) =>
        x.raw_code === "service_unavailable" &&
        inWindow(byId.get(x.merchant_reference)!, "2026-11-12T14:00", "2026-11-12T16:00") ===
          inside,
    ).length;
  const total = (inside: boolean) =>
    day.filter((p) => inWindow(p, "2026-11-12T14:00", "2026-11-12T16:00") === inside).length;
  scenarios.psp_a_outage = {
    requests_in_window: total(true),
    unavailable_in_window: unavailable(true),
    requests_outside: total(false),
    unavailable_outside: unavailable(false),
  };
}

{
  // UK-scoped degradation on PSP A
  const day = onDay("2026-11-18").filter((p) => servable(p, "psp_a"));
  const deg = await run(SCENARIOS.psp_a_uk_degradation, "psp_a", day);
  const base = await run(SCENARIOS.normal, "psp_a", day);
  const techRate = (r: RunResult, gb: boolean) => {
    const recs = r.processor
      .inspectAll()
      .filter((x) => (byId.get(x.merchant_reference)!.issuer_country === "GB") === gb);
    return {
      n: recs.length,
      technical_failures: recs.filter((x) => x.raw_code === "internal_processing_error").length,
    };
  };
  scenarios.psp_a_uk_degradation = {
    gb: { degraded: techRate(deg, true), normal: techRate(base, true) },
    non_gb: { degraded: techRate(deg, false), normal: techRate(base, false) },
    note: "Self-reported provider health stays 'operational' during scoped degradation (by design).",
  };
}

{
  // Latency spike on PSP B
  const day = onDay("2026-11-20").filter((p) => servable(p, "psp_b"));
  const r = await run(SCENARIOS.psp_b_latency_spike, "psp_b", day);
  const base = await run(SCENARIOS.normal, "psp_b", day);
  scenarios.psp_b_latency_spike = {
    unknown_outcomes_spike_scenario: r.outcomes["unknown"] ?? 0,
    unknown_outcomes_normal_scenario: base.outcomes["unknown"] ?? 0,
    requests_in_window: day.filter((p) => inWindow(p, "2026-11-20T10:00", "2026-11-20T12:00"))
      .length,
    p99_latency_ms: { spike: pct(r.latencies, 0.99), normal: pct(base.latencies, 0.99) },
  };
}

{
  // Capacity on PSP C (Black-Friday-like day)
  const day = onDay("2026-11-27").filter((p) => servable(p, "psp_c"));
  const r = await run(SCENARIOS.psp_c_capacity_black_friday, "psp_c", day);
  const rejected = r.processor
    .inspectAll()
    .filter((x) => x.raw_code === "429_capacity_exceeded").length;
  scenarios.psp_c_capacity_black_friday = {
    requests: day.length,
    capacity_rejections: rejected,
    rejection_rate: r4(rejected / day.length),
    cap_per_minute: 3,
  };
}

{
  // Correlated outage
  const out: Record<string, unknown> = {};
  for (const provider of PROVIDERS) {
    const win = pop.requests.filter(
      (p) => inWindow(p, "2026-11-22T03:00", "2026-11-22T03:30") && servable(p, provider),
    );
    const r = await run(SCENARIOS.correlated_outage, provider, win);
    out[provider] = {
      requests_in_window: win.length,
      unavailable: r.processor.inspectAll().filter((x) => x.raw_code === "service_unavailable")
        .length,
    };
  }
  scenarios.correlated_outage = out;
}

{
  // Drift and reverse drift: UK Mastercard on A and B, before/after the hidden change
  const ukmc = (p: PaymentRequest) => p.issuer_country === "GB" && p.card_network === "mastercard";
  const before = (p: PaymentRequest) => ukmc(p) && p.created_at < "2026-11-15";
  const after = (p: PaymentRequest) => ukmc(p) && p.created_at >= "2026-11-15";
  for (const name of ["uk_mastercard_drift", "uk_mastercard_reverse_drift"] as const) {
    const out: Record<string, unknown> = {};
    for (const provider of ["psp_a", "psp_b"] as const) {
      const r = await run(
        SCENARIOS[name],
        provider,
        pop.requests.filter((p) => ukmc(p) && servable(p, provider)),
      );
      const sum = (rows: ReturnType<typeof calibrate>) => {
        const n = rows.reduce((a, x) => a + x.n, 0);
        return {
          n,
          observed: r4(rows.reduce((a, x) => a + x.observed * x.n, 0) / n),
          expected: r4(rows.reduce((a, x) => a + x.expected * x.n, 0) / n),
        };
      };
      out[provider] = {
        before: sum(calibrate(r, provider, before)),
        after: sum(calibrate(r, provider, after)),
      };
    }
    scenarios[name] = out;
  }
}

// ------------------------------------------------------------------ 3. events
const events: Record<string, unknown> = {};
for (const name of ["normal", "event_delivery_disruption"] as const) {
  const scenario = SCENARIOS[name];
  const payments = pop.requests.filter((p) => servable(p, "psp_a")).slice(0, 5_000);
  const clock = new VirtualClock(payments[0]!.created_at);
  const world = new HiddenWorld(scenario, SYNTHETIC_FX_V1, pop.credentials);
  const processor = new SimulatedProcessor({ providerId: "psp_a", world, clock });
  const secret = "whsec_sim_qa_only_not_a_real_secret";
  const channel = new EventDeliveryChannel(processor, scenario, clock, secret);
  for (const p of payments) {
    clock.advanceTo(p.created_at);
    const req = authRequest(p, creds.get(p.credential_id)!, "psp_a");
    const r = await processor.authorize(req);
    if (r.outcome === "authorized") {
      await processor.capture({
        provider_operation_key: `${req.provider_operation_key}:cap`,
        provider_reference: r.provider_reference,
        amount_minor: p.amount_minor,
      });
    }
  }
  const delivered = channel.deliverDue(new Date(clock.now().getTime() + 7 * 86_400_000));
  const lastSeq = new Map<string, number>();
  let reordered = 0;
  let invalid = 0;
  const delays: number[] = [];
  for (const d of delivered) {
    const e = JSON.parse(d.raw_body) as {
      provider_reference: string;
      sequence: number;
      created_at: string;
    };
    if (
      !verifySignature(d.raw_body, d.headers[SIGNATURE_HEADER], secret, Date.parse(d.deliver_at))
        .valid
    )
      invalid++;
    if (d.attempt === 1) {
      delays.push(Date.parse(d.deliver_at) - Date.parse(e.created_at));
      const prev = lastSeq.get(e.provider_reference) ?? 0;
      if (e.sequence < prev) reordered++;
      lastSeq.set(e.provider_reference, Math.max(prev, e.sequence));
    }
  }
  events[name] = {
    ...channel.getStats(),
    out_of_order_first_deliveries: reordered,
    invalid_signatures: invalid,
    delivery_delay_ms: { p50: pct(delays, 0.5), p95: pct(delays, 0.95), max: pct(delays, 1) },
  };
}

// ------------------------------------------------------------------ report
const flagged = Object.entries(calibration).flatMap(([prov, rows]) =>
  rows.filter((r) => r.flag).map((r) => `${prov} ${r.segment}`),
);
const result = {
  generated_by: "scripts/simulator-qa.ts",
  evaluator_only: true,
  seed: SEED,
  world_config_version: NOVACOMMERCE_WORLD_V2.config_version,
  world_config_hash: configHash(NOVACOMMERCE_WORLD_V2),
  payments_csv_sha256: sha256(toCsv(pop.requests, CSV_COLUMNS)),
  runtime_ms: 0,
  normal,
  calibration,
  calibration_flags_abs_z_gt_3: flagged,
  scenarios,
  events,
};
result.runtime_ms = Math.round(performance.now() - started);
writeFileSync("docs/reports/simulator-qa-m2.json", JSON.stringify(result, null, 2) + "\n");

const md: string[] = [];
md.push("# Simulator QA — Milestone 2", "");
md.push(
  "> Generated by `npm run qa:simulator` (scripts/simulator-qa.ts). **Evaluator-only**: this report reads hidden simulator parameters to check the fictional world behaves as configured. Synthetic data; not a benchmark of any real provider. Do not edit by hand — re-run the script.",
  "",
);
md.push(
  `Seed ${SEED} · world \`${result.world_config_version}\` (hash \`${result.world_config_hash}\`) · 100,000 requests · payments CSV SHA-256 \`${result.payments_csv_sha256.slice(0, 16)}…\` · runtime ${(result.runtime_ms / 1000).toFixed(1)} s`,
  "",
);
md.push("## 1. Normal scenario, each provider over every request it can serve", "");
md.push(
  "| Provider | Servable | Authorized | Declined | Requires action | Unknown | Tech failure rate (configured) | Latency P50 / P95 / P99 ms (configured median) |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
);
for (const p of PROVIDERS) {
  const n = normal[p] as {
    servable_requests: number;
    outcomes: Record<string, number>;
    technical_failure_rate: number;
    configured_technical_error_rate: number;
    latency_ms: { p50: number; p95: number; p99: number; configured_median: number };
  };
  md.push(
    `| ${p} | ${n.servable_requests} | ${n.outcomes.authorized ?? 0} | ${n.outcomes.declined ?? 0} | ${n.outcomes.requires_action ?? 0} | ${n.outcomes.unknown ?? 0} | ${(n.technical_failure_rate * 100).toFixed(2)}% (${(n.configured_technical_error_rate * 100).toFixed(1)}%) | ${n.latency_ms.p50} / ${n.latency_ms.p95} / ${n.latency_ms.p99} (${n.latency_ms.configured_median}) |`,
  );
}
md.push("", "## 2. Approval calibration by segment (provider truth vs hidden target)", "");
md.push(
  "Issuer-decided attempts only (approved or issuer-declined). `z` = (observed − expected) / binomial SE; |z| > 3 is flagged.",
  "",
);
md.push(
  "| Segment | " + PROVIDERS.map((p) => `${p} n · obs / exp · z`).join(" | ") + " |",
  "| --- | " + PROVIDERS.map(() => "---").join(" | ") + " |",
);
const segs = [
  ...new Set(Object.values(calibration).flatMap((rows) => rows.map((r) => r.segment))),
].sort();
for (const s of segs) {
  md.push(
    `| ${s} | ` +
      PROVIDERS.map((p) => {
        const r = calibration[p]!.find((x) => x.segment === s);
        return r
          ? `${r.n} · ${(r.observed * 100).toFixed(1)} / ${(r.expected * 100).toFixed(1)} · ${r.z}${r.flag ? " ⚠" : ""}`
          : "not servable";
      }).join(" | ") +
      " |",
  );
}
md.push(
  "",
  flagged.length
    ? `**Flagged (|z| > 3):** ${flagged.join(", ")}`
    : "**No segment flagged at |z| > 3.**",
  "",
);
md.push("## 3. Scenarios", "", "```json", JSON.stringify(scenarios, null, 2), "```", "");
md.push(
  "## 4. Webhook delivery (PSP A, first 5,000 servable payments, authorize + capture)",
  "",
  "```json",
  JSON.stringify(events, null, 2),
  "```",
  "",
);
writeFileSync("docs/reports/SIMULATOR_QA_M2.md", md.join("\n") + "\n");
console.log(
  JSON.stringify(
    {
      written: ["docs/reports/SIMULATOR_QA_M2.md", "docs/reports/simulator-qa-m2.json"],
      runtime_ms: result.runtime_ms,
      calibration_flags: flagged,
    },
    null,
    2,
  ),
);
