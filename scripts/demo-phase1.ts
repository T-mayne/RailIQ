/**
 * Phase 1 developer demonstration (Section 29, step 4).
 *
 *   npm run demo            # structured JSON-ish console output
 *   npm run demo -- --json  # machine-readable JSON only
 *
 * Shows, using ONLY synthetic data and no external services:
 *   1. a normal authorization
 *   2. a shared issuer decline
 *   3. a confirmed technical failure
 *   4. an authorization whose response is lost (RailIQ: unknown -> verified authorized)
 * plus a natural (non-injected) batch through PSP A with actual observed outcome counts.
 *
 * Each case prints RailIQ's own attempt record next to the provider's independent record.
 */
import { VirtualClock } from "../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { formatMinor } from "../lib/money/currency.ts";
import { AttemptRecorder, InMemoryAttemptStore } from "../lib/payments/attempt-recorder.ts";
import type { AuthorizationRequest } from "../lib/processors/contract.ts";
import type { PaymentRequest, SyntheticCredential } from "../lib/payments/types.ts";
import { NOVACOMMERCE_WORLD_CURRENT } from "../simulator/config/world.ts";
import { generatePopulation } from "../simulator/generators/population.ts";
import { HiddenWorld } from "../simulator/hidden/world.ts";
import { SimulatedProcessor } from "../simulator/processor-behaviors/simulated-processor.ts";
import type { Injection, Scenario } from "../simulator/scenarios/scenario.ts";

const SEED = 42;
const jsonOnly = process.argv.includes("--json");

const pop = generatePopulation({
  seed: SEED,
  world: NOVACOMMERCE_WORLD_CURRENT,
  merchant: NOVACOMMERCE_V1,
  fx: SYNTHETIC_FX_V1,
  requestCount: 5_000,
});
const creds = new Map(pop.credentials.map((c) => [c.credential_id, c]));

// Payments PSP A can actually serve (active, portable token, supported currency/network).
const servable = pop.requests.filter((p) => {
  const c = creds.get(p.credential_id)!;
  return (
    c.status === "active" &&
    c.compatible_providers.includes("psp_a") &&
    ["USD", "GBP", "EUR", "BRL"].includes(p.currency)
  );
});

function authRequest(p: PaymentRequest, c: SyntheticCredential): AuthorizationRequest {
  return {
    provider_operation_key: `psp_a:${p.payment_id}:auth:1`,
    merchant_reference: p.payment_id,
    attempt_id: `att_${p.payment_id.slice(4)}_1`,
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

// Pick four distinct payments (first UK Mastercard for the normal case, to echo the spec).
const ukMc = servable.find((p) => p.issuer_country === "GB" && p.card_network === "mastercard")!;
const others = servable.filter((p) => p !== ukMc);
const cases: Array<{ label: string; payment: PaymentRequest; injection: Injection }> = [
  { label: "1. Normal authorization", payment: ukMc, injection: { kind: "approve" } },
  {
    label: "2. Shared issuer decline (insufficient funds)",
    payment: others[0]!,
    injection: { kind: "shared_issuer_decline", reason: "insufficient_funds" },
  },
  {
    label: "3. Confirmed technical failure",
    payment: others[1]!,
    injection: { kind: "technical_failure" },
  },
  {
    label: "4. Provider authorizes, response is lost (timeout)",
    payment: others[2]!,
    injection: { kind: "approved_then_response_lost" },
  },
];

const scenario: Scenario = {
  scenario_id: "phase1_demo",
  version: "scenario.phase1_demo.v1",
  seed: SEED,
  injections: Object.fromEntries(cases.map((c) => [c.payment.payment_id, { psp_a: c.injection }])),
};

const clock = new VirtualClock("2026-11-01T12:00:00.000Z");
const world = new HiddenWorld(scenario, SYNTHETIC_FX_V1, pop.credentials);
const pspA = new SimulatedProcessor({ providerId: "psp_a", world, clock });
const store = new InMemoryAttemptStore();
const recorder = new AttemptRecorder(store, clock);

const report: Record<string, unknown>[] = [];

for (const { label, payment, injection } of cases) {
  const c = creds.get(payment.credential_id)!;
  const req = authRequest(payment, c);
  let railiq = await recorder.submitAuthorization(pspA, req);
  const railiqBeforeVerify = railiq.status;
  if (railiq.status === "unknown") railiq = await recorder.verifyUnknown(pspA, req.attempt_id);
  const provider = pspA.inspect(req.provider_operation_key);
  report.push({
    case: label,
    simulator_injection: injection.kind,
    payment: {
      payment_id: payment.payment_id,
      amount: `${formatMinor(payment.amount_minor, payment.currency)} ${payment.currency}`,
      amount_minor: payment.amount_minor,
      issuer_country: payment.issuer_country,
      card_network: payment.card_network,
      funding_type: payment.funding_type,
      credential_id: payment.credential_id,
    },
    railiq_attempt: {
      status_after_provider_call: railiqBeforeVerify,
      final_status: railiq.status,
      raw_code: railiq.raw_code,
      normalized_reason: railiq.normalized_reason,
      failure_class: railiq.failure_class,
      provider_reference: railiq.provider_reference,
      latency_ms: railiq.latency_ms,
      events: railiq.events.map(
        (e) => `${e.at} ${e.type}: ${e.previous_status ?? "-"} -> ${e.new_status}`,
      ),
    },
    provider_side_record_independent: provider
      ? {
          provider_reference: provider.provider_reference,
          status: provider.status,
          raw_code: provider.raw_code,
          amount_authorized_minor: provider.amount_authorized_minor,
        }
      : null,
  });
}

// Natural batch: no injections; outcomes come from the hidden world's stochastic model.
const naturalWorld = new HiddenWorld(
  { scenario_id: "normal", version: "scenario.normal.v1", seed: SEED },
  SYNTHETIC_FX_V1,
  pop.credentials,
);
const naturalClock = new VirtualClock("2026-11-01T00:00:00.000Z");
const naturalA = new SimulatedProcessor({
  providerId: "psp_a",
  world: naturalWorld,
  clock: naturalClock,
});
const naturalStore = new InMemoryAttemptStore();
const naturalRecorder = new AttemptRecorder(naturalStore, naturalClock);
const batch = servable.slice(0, 2_000);
const counts: Record<string, number> = {};
const reasons: Record<string, number> = {};
let unknownResolved = 0;
let unknownRemaining = 0;
for (const p of batch) {
  const req = authRequest(p, creds.get(p.credential_id)!);
  let rec = await naturalRecorder.submitAuthorization(naturalA, req);
  if (rec.status === "unknown") {
    rec = await naturalRecorder.verifyUnknown(naturalA, req.attempt_id);
    if (rec.status === "unknown") unknownRemaining++;
    else unknownResolved++;
  }
  counts[rec.status] = (counts[rec.status] ?? 0) + 1;
  if (rec.normalized_reason)
    reasons[rec.normalized_reason] = (reasons[rec.normalized_reason] ?? 0) + 1;
}
// Bounded follow-up polling: unknowns that were not yet visible get re-verified later.
// (Phase 1 does this inline; milestone M2 adds the durable unresolved-operations queue.)
const countsBeforeFollowUp = { ...counts };
naturalClock.advance(30_000);
let resolvedOnFollowUp = 0;
for (const rec of naturalStore.all().filter((r) => r.status === "unknown")) {
  const after = await naturalRecorder.verifyUnknown(naturalA, rec.attempt_id);
  if (after.status !== "unknown") {
    resolvedOnFollowUp++;
    counts["unknown"] = (counts["unknown"] ?? 0) - 1;
    counts[after.status] = (counts[after.status] ?? 0) + 1;
  }
}
unknownRemaining -= resolvedOnFollowUp;

const providerAuthorized = naturalA.inspectAll().filter((r) => r.status === "authorized").length;
const railiqAuthorized = counts["authorized"] ?? 0;

const natural = {
  description:
    "Natural PSP A batch (no injections). Observed outcomes from the hidden synthetic model — illustrative simulation output, not a benchmark.",
  seed: SEED,
  submitted_attempts: batch.length,
  railiq_status_counts_immediately_after_calls: countsBeforeFollowUp,
  railiq_status_counts_after_30s_follow_up_verification: counts,
  normalized_reason_counts_after_immediate_verification: reasons,
  unknown_outcomes_resolved_by_immediate_status_lookup: unknownResolved,
  unknown_outcomes_resolved_by_follow_up_lookup: resolvedOnFollowUp,
  unknown_outcomes_still_unresolved: unknownRemaining,
  observed_attempt_approval_rate: Number((railiqAuthorized / batch.length).toFixed(4)),
  // Evaluator-only check: compares RailIQ's records against the provider's independent store.
  reconciliation_check: {
    provider_side_authorized_records: providerAuthorized,
    railiq_authorized_attempts: railiqAuthorized,
    match: providerAuthorized === railiqAuthorized,
  },
};

const output = {
  environment: "simulation",
  disclaimer:
    "Synthetic data and a fictional processor. No real cards, accounts, credentials or funds.",
  population: {
    seed: SEED,
    world_config_version: pop.world_config_version,
    requests_generated: pop.requests.length,
  },
  directed_cases: report,
  natural_batch: natural,
};

if (jsonOnly) {
  console.log(JSON.stringify(output, null, 2));
} else {
  console.log("RailIQ Phase 1 demo — SIMULATION ONLY (synthetic data, fictional PSP A)\n");
  for (const r of report) console.log(JSON.stringify(r, null, 2), "\n");
  console.log(JSON.stringify(natural, null, 2));
}
