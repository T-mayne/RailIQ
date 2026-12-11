/**
 * M8 experiment runner (spec §18). For every seed: one synthetic population; for every arm: a
 * fresh in-memory store, simulated world, breaker set and virtual clock, running the REAL payment
 * service through the shared traffic driver. Arms reuse the population's request ids, so the
 * same request meets the same hidden outcomes in every arm (common random numbers, ADR-041).
 *
 * Metrics come from the central `summarize()` (same as dashboards). Evaluator-only figures
 * (true duplicate authorizations at the processors) are read from simulator state AFTER the arm
 * finishes; they never reach the router.
 */
import { createHash } from "node:crypto";
import { generateTestApiKey } from "../../lib/api/keys.ts";
import { createPaymentService } from "../../lib/api/payments-api.ts";
import {
  applyFilter,
  summarize,
  type AnalyticsContext,
  type AnalyticsFilter,
  type RateValue,
} from "../../lib/analytics/compute.ts";
import { VirtualClock } from "../../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../../lib/eligibility/registry.ts";
import { emptyModel, type EstimatorModel } from "../../lib/estimation/hierarchical.ts";
import type { LatencyModel } from "../../lib/estimation/latency.ts";
import {
  canonicalJson,
  definitionHash,
  experimentIdFor,
  populationKey,
  ExperimentDefinition,
  type ArmSpec,
} from "../../lib/experiments/definition.ts";
import { pairedDifference, type PairedDifference } from "../../lib/experiments/stats.ts";
import { BREAKER_V1 } from "../../lib/health/breaker.ts";
import { HealthMonitor } from "../../lib/health/monitor.ts";
import type { ProviderId, SyntheticCredential } from "../../lib/payments/types.ts";
import { policyIdFor } from "../../lib/policies/policy.ts";
import { PRICING_BOOKS } from "../../lib/pricing/agreements.ts";
import { MemoryPaymentStore } from "../../lib/store/memory.ts";
import type { CredentialRow, PaymentStore, Scope } from "../../lib/store/types.ts";
import { generatePopulation } from "../generators/population.ts";
import { LOCAL_WORLD, localSimulation, localWorldPopulation } from "../runtime/local-world.ts";
import { SCENARIOS } from "../scenarios/library.ts";
import { driveTraffic, type PopulationRequest } from "./traffic.ts";

const SCOPE: Scope = { merchant_id: NOVACOMMERCE_V1.merchant_id, environment: "simulation" };
const PROVIDERS: ProviderId[] = ["psp_a", "psp_b", "psp_c"];
const SIM_SECRETS: Record<ProviderId, string> = {
  psp_a: "whsec_experiment_psp_a_synthetic",
  psp_b: "whsec_experiment_psp_b_synthetic",
  psp_c: "whsec_experiment_psp_c_synthetic",
};
const APPROVED_AT_PROCESSOR = new Set([
  "authorized",
  "captured",
  "voided",
  "refunded",
  "partially_refunded",
]);
const RESUBMIT_SUFFIX = "_r1";

/** Every assumption that shapes the numbers; written into each manifest. */
export const METHOD = {
  comparison:
    "Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).",
  common_random_numbers:
    "Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).",
  contribution:
    "Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.",
  naive_resubmission:
    "Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.",
  evaluator_only:
    "True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.",
  limits:
    "Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.",
} as const;

export interface ArmMetrics {
  requests: number;
  payments: number;
  resubmissions: number;
  attempts: number;
  first_attempt_auth_rate: number | null;
  eventual_auth_rate: number | null;
  /** Requests with ≥ 1 authorized payment / population requests (counts resubmissions once). */
  request_auth_rate: number;
  captured_volume: number;
  estimated_fees: number;
  contribution: number;
  contribution_per_1000_requests: number;
  effective_fee_rate: number | null;
  technical_error_rate: number | null;
  unknown_outcome_rate: number | null;
  retry_recovery_rate: number | null;
  pending_payments: number;
  latency_p50_ms: number | null;
  latency_p95_ms: number | null;
  /** Share of submitted attempts per processor. */
  traffic_share: Record<ProviderId, number>;
  recorded_duplicate_auth_rate: number | null;
  /** Evaluator-only: requests the processors approved more than once (simulator truth). */
  true_duplicate_requests: number;
  /** Evaluator-only: processor-approved authorizations whose payment RailIQ does not hold as authorized/captured. */
  approved_not_held: number;
  /** The definition's focus segment, when set (same central metrics, filtered). */
  focus: {
    payments: number;
    first_attempt_auth_rate: number | null;
    eventual_auth_rate: number | null;
    contribution_per_1000_payments: number | null;
    traffic_share: Record<ProviderId, number>;
  } | null;
}

export interface ArmSeedResult {
  seed: number;
  population_sha256: string;
  metrics: ArmMetrics;
  http: Record<string, number>;
  wall_ms: number;
}

export interface ExperimentResult {
  experiment_id: string;
  definition: ExperimentDefinition;
  definition_sha256: string;
  manifest: Record<string, unknown>;
  arms: Array<{ arm_id: string; label: string; per_seed: ArmSeedResult[] }>;
  comparisons: Array<{ arm_id: string; metric: keyof ArmMetrics; diff: PairedDifference }>;
}

export interface RunnerDeps {
  model: EstimatorModel;
  latency: LatencyModel;
  /** e.g. git commit + dirty flag; recorded, never trusted for logic. */
  software: { commit: string; dirty: boolean; source_sha256?: string };
  log?: (msg: string) => void;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  /** Server jobs: yield to the event loop every N requests so the API stays responsive. */
  yieldEvery?: number;
  /** Called after each arm × seed (used to store results progressively). */
  onArmResult?: (arm: ArmSpec, result: ArmSeedResult) => void | Promise<void>;
  /** Tests/evaluator only: inspect an arm's isolated store and simulator after it finishes. */
  onArmFinished?: (x: {
    arm: ArmSpec;
    seed: number;
    store: MemoryPaymentStore;
    sim: ReturnType<typeof localSimulation>;
  }) => void | Promise<void>;
}

/** Metrics compared against the baseline (numbers only; null-valued metrics are skipped). */
export const COMPARED: Array<keyof ArmMetrics> = [
  "first_attempt_auth_rate",
  "eventual_auth_rate",
  "request_auth_rate",
  "captured_volume",
  "estimated_fees",
  "contribution_per_1000_requests",
  "effective_fee_rate",
  "unknown_outcome_rate",
  "latency_p50_ms",
  "true_duplicate_requests",
];

function credentialRow(c: SyntheticCredential): CredentialRow {
  return {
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
  };
}

/** Raw averages: the same counts, no shrinkage toward parent levels, any n reported. */
export function rawEstimator(m: EstimatorModel): EstimatorModel {
  return {
    ...m,
    model_version: `${m.model_version}+raw`,
    params: { ...m.params, prior_strength: 0, min_n: 1 },
  };
}

export function populationFor(def: ExperimentDefinition, seed: number) {
  const local = localWorldPopulation();
  const hash8 = populationKey(def);
  const pop = generatePopulation({
    ...LOCAL_WORLD,
    requestCount: def.population.size,
    customerCount: local.customers.length,
    stream: {
      label: `experiment.v1.${seed}`,
      start: def.population.start,
      days: def.population.days,
      idPrefix: `pay_exp_${hash8}_s${seed}_`,
    },
  });
  if (JSON.stringify(pop.credentials) !== JSON.stringify(local.credentials))
    throw new Error("experiment population must reuse the seeded credentials exactly");
  const requests = [...pop.requests].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.payment_id.localeCompare(b.payment_id),
  );
  const sha = createHash("sha256")
    .update(
      canonicalJson(
        requests.map((r) => [
          r.payment_id,
          r.created_at,
          r.amount_minor,
          r.currency,
          r.credential_id,
        ]),
      ),
    )
    .digest("hex");
  return { requests, population_sha256: sha, world: pop.world_config_version };
}

const v = (r: RateValue | null | undefined) => (r ? r.value : null);

export async function runArm(
  def: ExperimentDefinition,
  arm: ArmSpec,
  seed: number,
  requests: PopulationRequest[],
  deps: RunnerDeps,
): Promise<{ metrics: ArmMetrics; http: Record<string, number> }> {
  const scenario = SCENARIOS[def.scenario_id as keyof typeof SCENARIOS];
  if (!scenario) throw new Error(`unknown scenario ${def.scenario_id}`);
  const store = new MemoryPaymentStore();
  const key = generateTestApiKey();
  store.addApiKey(key.hash, { ...SCOPE, key_id: "key_experiment", prefix: key.prefix });
  for (const c of localWorldPopulation().credentials) store.addCredential(SCOPE, credentialRow(c));
  const at = requests[0]?.created_at ?? def.population.start;
  await store.insertPolicy({
    ...SCOPE,
    policy_id: policyIdFor(SCOPE, 1),
    version: 1,
    status: "active",
    strategy: arm.strategy,
    margin_bps: def.margin_bps,
    allowed_processors: PROVIDERS,
    processor_rules: [],
    retry_budget: arm.retry_budget,
    notes: `experiment arm ${arm.arm_id}`,
    based_on: null,
    created_by: "experiment",
    created_at: at,
    activated_by: "experiment",
    activated_at: at,
    archived_at: null,
  });
  const runId = `run_exp_${definitionHash(def).slice(0, 12)}_s${seed}_${arm.arm_id}`;
  await store.insertRun({
    ...SCOPE,
    run_id: runId,
    kind: "experiment",
    label: `${def.experiment_key} / ${arm.arm_id} / seed ${seed}`,
    scenario: scenario.version,
    seed: String(seed),
    manifest: {},
    created_at: at,
    completed_at: null,
  });

  const clock = new VirtualClock(at);
  const sim = localSimulation(clock, SIM_SECRETS, { ...scenario, seed });
  const health = arm.breaker
    ? new HealthMonitor(clock, BREAKER_V1, (p) => `acct_nova_${p}`)
    : undefined;
  const ids = requests.map((r) => r.payment_id);
  let seq = 0;
  const service = createPaymentService({
    store,
    processors: sim.processors,
    registry: CAPABILITY_REGISTRY_V1,
    pricing: PRICING_BOOKS[arm.pricing_book ?? def.pricing_book],
    fx: SYNTHETIC_FX_V1,
    model:
      arm.estimator === "raw"
        ? rawEstimator(deps.model)
        : arm.estimator === "none"
          ? emptyModel(NOVACOMMERCE_V1.no_history_approval_probability!)
          : deps.model,
    latency: deps.latency,
    preferenceFor: () => NOVACOMMERCE_V1.processor_preference,
    marginBpsFor: () => def.margin_bps,
    clock,
    customerAuthentication: sim.completeAuthentication,
    ...(health ? { health } : {}),
    webhookSecrets: SIM_SECRETS,
    runId,
    newId: (prefix) =>
      prefix === "pay" ? ids.shift()! : `${prefix}_${arm.arm_id}_s${seed}_${(++seq).toString(36)}`,
  });

  let resubmissions = 0;
  const { http } = await driveTraffic({
    service,
    sim,
    clock,
    store,
    scope: SCOPE,
    apiKey: key.key,
    requests,
    seed,
    capture_share: def.capture_share,
    authentication_completion: def.authentication_completion,
    followupLabel: "experiment_followup",
    ...(deps.signal ? { signal: deps.signal } : {}),
    ...(deps.yieldEvery ? { yieldEvery: deps.yieldEvery } : {}),
    ...(arm.naive_resubmit
      ? {
          afterPayment: async (r, paymentId, call) => {
            const p = await store.getPayment(SCOPE, paymentId);
            if (!p || (p.status !== "failed" && p.status !== "unknown")) return;
            // A failure before any attempt (no route) is not resubmitted: nothing could change.
            if (!p.active_attempt_id && p.status === "failed") return;
            const again = `${paymentId}${RESUBMIT_SUFFIX}`;
            sim.linkResubmission(again, paymentId);
            ids.unshift(again);
            resubmissions++;
            await call(
              "POST",
              "/payments",
              {
                order_id: `order_${again}`,
                amount_minor: r.amount_minor,
                currency: r.currency,
                credential_id: r.credential_id,
              },
              `idem_${again}`,
            );
            const second = await store.getPayment(SCOPE, again);
            if (second?.status === "authorized")
              await call("POST", `/payments/${again}/capture`, {}, `cap_${again}`);
          },
        }
      : {}),
  });

  await deps.onArmFinished?.({ arm, seed, store, sim });
  const ctx: AnalyticsContext = {
    fx: SYNTHETIC_FX_V1,
    reporting_currency: "USD",
    margin_bps: def.margin_bps,
  };
  const facts = await store.listPaymentFacts(SCOPE, {});
  const s = summarize(facts, ctx);
  const requestOf = (paymentId: string) =>
    paymentId.endsWith(RESUBMIT_SUFFIX) ? paymentId.slice(0, -RESUBMIT_SUFFIX.length) : paymentId;
  const authorizedRequests = new Set(
    facts
      .filter((f) => f.status === "authorized" || f.status === "captured")
      .map((f) => requestOf(f.payment_id)),
  );
  const attempts = facts.flatMap((f) => f.attempts).filter((a) => a.status !== "intent_recorded");
  const share = Object.fromEntries(
    PROVIDERS.map((p) => [
      p,
      attempts.length ? attempts.filter((a) => a.processor_id === p).length / attempts.length : 0,
    ]),
  ) as Record<ProviderId, number>;

  // Evaluator-only: what the processors actually approved.
  const held = new Set(
    facts
      .filter((f) => f.status === "authorized" || f.status === "captured")
      .map((f) => f.payment_id),
  );
  const approvalsPerRequest = new Map<string, number>();
  let approvedNotHeld = 0;
  for (const p of PROVIDERS)
    for (const rec of sim.processors[p].inspectAll()) {
      if (!APPROVED_AT_PROCESSOR.has(rec.status)) continue;
      const req = requestOf(rec.merchant_reference);
      approvalsPerRequest.set(req, (approvalsPerRequest.get(req) ?? 0) + 1);
      if (!held.has(rec.merchant_reference) && rec.status !== "voided") approvedNotHeld++;
    }

  const requestsN = requests.length;
  const metrics: ArmMetrics = {
    requests: requestsN,
    payments: facts.length,
    resubmissions,
    attempts: attempts.length,
    first_attempt_auth_rate: v(s.first_attempt_auth_rate as RateValue),
    eventual_auth_rate: v(s.eventual_auth_rate as RateValue),
    request_auth_rate: requestsN ? authorizedRequests.size / requestsN : 0,
    captured_volume: s.captured_volume as number,
    estimated_fees: s.estimated_fees as number,
    contribution: s.contribution as number,
    contribution_per_1000_requests: requestsN ? ((s.contribution as number) * 1000) / requestsN : 0,
    effective_fee_rate: v(s.effective_fee_rate as RateValue),
    technical_error_rate: v(s.technical_error_rate as RateValue),
    unknown_outcome_rate: v(s.unknown_outcome_rate as RateValue),
    retry_recovery_rate: v(s.retry_recovery_rate as RateValue),
    pending_payments: s.pending_payments as number,
    latency_p50_ms: (s.processor_latency as { p50: number | null }).p50,
    latency_p95_ms: (s.processor_latency as { p95: number | null }).p95,
    traffic_share: share,
    recorded_duplicate_auth_rate: v(s.duplicate_auth_rate as RateValue),
    true_duplicate_requests: [...approvalsPerRequest.values()].filter((n) => n > 1).length,
    approved_not_held: approvedNotHeld,
    focus: null,
  };
  if (def.focus) {
    const f: AnalyticsFilter = {
      ...(def.focus.country ? { country: def.focus.country } : {}),
      ...(def.focus.network ? { network: def.focus.network } : {}),
      ...(def.focus.from ? { from: def.focus.from } : {}),
      ...(def.focus.to ? { to: def.focus.to } : {}),
    };
    const ff = applyFilter(facts, f, ctx);
    const fs = summarize(ff, ctx);
    const fa = ff.flatMap((x) => x.attempts).filter((a) => a.status !== "intent_recorded");
    metrics.focus = {
      payments: ff.length,
      first_attempt_auth_rate: v(fs.first_attempt_auth_rate as RateValue),
      eventual_auth_rate: v(fs.eventual_auth_rate as RateValue),
      contribution_per_1000_payments: ff.length
        ? ((fs.contribution as number) * 1000) / ff.length
        : null,
      traffic_share: Object.fromEntries(
        PROVIDERS.map((p) => [
          p,
          fa.length ? fa.filter((a) => a.processor_id === p).length / fa.length : 0,
        ]),
      ) as Record<ProviderId, number>,
    };
  }
  return { metrics, http };
}

export async function runExperiment(
  input: ExperimentDefinition,
  deps: RunnerDeps,
): Promise<ExperimentResult> {
  const def = ExperimentDefinition.parse(input);
  const scenario = SCENARIOS[def.scenario_id as keyof typeof SCENARIOS];
  if (!scenario) throw new Error(`unknown scenario ${def.scenario_id}`);
  const startedAt = new Date().toISOString();
  const arms = def.arms.map((a) => ({
    arm_id: a.arm_id,
    label: a.label,
    per_seed: [] as ArmSeedResult[],
  }));
  const total = def.seeds.length * def.arms.length;
  let done = 0;
  let world = "";
  for (const seed of def.seeds) {
    const pop = populationFor(def, seed);
    world = pop.world;
    for (const [i, arm] of def.arms.entries()) {
      if (deps.signal?.aborted) throw new Error("cancelled");
      const t0 = Date.now();
      const { metrics, http } = await runArm(def, arm, seed, pop.requests, deps);
      const armResult: ArmSeedResult = {
        seed,
        population_sha256: pop.population_sha256,
        metrics,
        http,
        wall_ms: Date.now() - t0,
      };
      arms[i]!.per_seed.push(armResult);
      await deps.onArmResult?.(arm, armResult);
      deps.onProgress?.(++done, total);
      deps.log?.(
        `seed ${seed} ${arm.arm_id}: ${metrics.payments} payments, ` +
          `${((Date.now() - t0) / 1000).toFixed(1)} s`,
      );
    }
  }
  const base = arms.find((a) => a.arm_id === def.baseline_arm)!;
  const comparisons: ExperimentResult["comparisons"] = [];
  for (const a of arms) {
    if (a === base) continue;
    for (const metric of COMPARED) {
      const xs = a.per_seed.map((r) => r.metrics[metric]);
      const bs = base.per_seed.map((r) => r.metrics[metric]);
      if (xs.some((x) => typeof x !== "number") || bs.some((x) => typeof x !== "number")) continue;
      comparisons.push({
        arm_id: a.arm_id,
        metric,
        diff: pairedDifference(xs as number[], bs as number[]),
      });
    }
  }
  return {
    experiment_id: experimentIdFor(def),
    definition: def,
    definition_sha256: definitionHash(def),
    manifest: {
      runner: "experiment-core.v1",
      software: deps.software,
      model: deps.model.model_version,
      model_data_sha256: deps.model.data_sha256,
      latency_model: deps.latency.model_version,
      scenario: scenario.version,
      pricing_book: PRICING_BOOKS[def.pricing_book].book_version,
      registry: CAPABILITY_REGISTRY_V1.version,
      breaker: BREAKER_V1.version,
      fx: SYNTHETIC_FX_V1.id,
      world,
      populations: Object.fromEntries(
        def.seeds.map((s) => [
          String(s),
          base.per_seed.find((r) => r.seed === s)!.population_sha256,
        ]),
      ),
      method: METHOD,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
    },
    arms,
    comparisons,
  };
}

/**
 * Run an experiment and record it: a 'running' row first, each arm × seed as it finishes, then
 * 'completed' with manifest and comparisons — or 'failed' / 'cancelled' with the error, so an
 * unfinished run is never silently lost. Returns the result (throws after recording a failure).
 */
export async function runAndStore(
  def: ExperimentDefinition,
  deps: RunnerDeps,
  o: {
    store: PaymentStore;
    scope: Scope;
    kind: "reference" | "lab";
    createdBy: string;
    /** Called once the 'running' row is written (before any arm runs). */
    onRecorded?: () => void;
  },
): Promise<ExperimentResult> {
  const parsed = ExperimentDefinition.parse(def);
  const experimentId = experimentIdFor(parsed);
  await o.store.insertExperiment({
    ...o.scope,
    experiment_id: experimentId,
    experiment_key: parsed.experiment_key,
    kind: o.kind,
    title: parsed.title,
    definition: parsed as unknown as Record<string, unknown>,
    definition_sha256: definitionHash(parsed),
    status: "running",
    manifest: {},
    comparisons: [],
    error: null,
    created_by: o.createdBy,
    created_at: new Date().toISOString(),
    completed_at: null,
  });
  o.onRecorded?.();
  try {
    const result = await runExperiment(parsed, {
      ...deps,
      onArmResult: async (arm, r) => {
        await o.store.insertExperimentArm({
          experiment_id: experimentId,
          arm_id: arm.arm_id,
          seed: r.seed,
          label: arm.label,
          population_sha256: r.population_sha256,
          metrics: r.metrics as unknown as Record<string, unknown>,
          http: r.http,
          wall_ms: r.wall_ms,
        });
        await deps.onArmResult?.(arm, r);
      },
    });
    await o.store.finishExperiment(
      experimentId,
      {
        status: "completed",
        manifest: result.manifest,
        comparisons: result.comparisons,
        error: null,
      },
      new Date().toISOString(),
    );
    return result;
  } catch (e) {
    const cancelled = deps.signal?.aborted ?? false;
    await o.store.finishExperiment(
      experimentId,
      {
        status: cancelled ? "cancelled" : "failed",
        manifest: { runner: "experiment-core.v1", software: deps.software },
        comparisons: [],
        error: e instanceof Error ? e.message.slice(0, 500) : "unknown error",
      },
      new Date().toISOString(),
    );
    throw e;
  }
}
