import { randomUUID } from "node:crypto";
import { DEMO_USERS, SESSION_COOKIE, signSession } from "../../lib/auth/session.ts";
import postgres from "postgres";
import { BREAKER_V1, type BreakerConfig } from "../../lib/health/breaker.ts";
import { HealthMonitor } from "../../lib/health/monitor.ts";
import { EventDeliveryChannel, type DeliveryEnvelope } from "../../simulator/events/delivery.ts";
import type { ConditionWindow } from "../../simulator/scenarios/scenario.ts";
import {
  createPaymentService,
  type PaymentService,
  SimulatedCrash,
  type FaultPoint,
  type RecoverySummary,
} from "../../lib/api/payments-api.ts";
import { policyIdFor, type PolicyDraft, type RoutingPolicyRow } from "../../lib/policies/policy.ts";
import { generateTestApiKey } from "../../lib/api/keys.ts";
import { VirtualClock } from "../../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import { evaluateEligibility } from "../../lib/eligibility/engine.ts";
import { CAPABILITY_REGISTRY_V1 } from "../../lib/eligibility/registry.ts";
import { emptyModel, type EstimatorModel } from "../../lib/estimation/hierarchical.ts";
import type { CurrencyCode } from "../../lib/money/currency.ts";
import { PRICING_BOOK_V1 } from "../../lib/pricing/agreements.ts";
import type { ProviderId, SyntheticCredential } from "../../lib/payments/types.ts";
import { MemoryPaymentStore } from "../../lib/store/memory.ts";
import { PostgresPaymentStore } from "../../lib/store/postgres.ts";
import type { CredentialRow, PaymentStore, Scope } from "../../lib/store/types.ts";
import { HiddenWorld } from "../../simulator/hidden/world.ts";
import { SimulatedProcessor } from "../../simulator/processor-behaviors/simulated-processor.ts";
import type { Injection, Scenario } from "../../simulator/scenarios/scenario.ts";
import { smallPopulation } from "./world.ts";
import type { SimulationControls } from "../../lib/api/ops-api.ts";
import { CONDITION_PRESET_DEFS, SCENARIO_INJECTIONS } from "../../simulator/runtime/controls.ts";
import { createExperimentJobs } from "../../simulator/lab/jobs.ts";
import {
  DEFAULT_LATENCY_PATH,
  DEFAULT_MODEL_PATH,
  loadLatencyFile,
  loadModelFile,
} from "../../lib/estimation/model-file.ts";

export const NOVA: Scope = { merchant_id: "merchant_nova", environment: "simulation" };
export const OTHER: Scope = { merchant_id: "merchant_other", environment: "simulation" };
export const BASE = "http://localhost/api/v1";

export type StoreKind = "memory" | "postgres";
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
// Tests truncate tables: refuse to point them at the dev database (`postgres`).
if (TEST_DATABASE_URL && new URL(TEST_DATABASE_URL).pathname === "/postgres" && !process.env.CI) {
  throw new Error("TEST_DATABASE_URL must be an isolated test database (use `npm run test:db`)");
}

export function toCredentialRow(c: SyntheticCredential): CredentialRow {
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

/** Wipe and seed the Postgres test database (tables from supabase/migrations). */
async function seedPostgres(
  url: string,
  creds: SyntheticCredential[],
  otherCred: SyntheticCredential,
  keys: { nova: { hash: string; prefix: string }; other: { hash: string; prefix: string } },
) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`truncate merchants, api_keys, customers, credentials, payments, payment_attempts,
      payment_events, captures, operations, audit_logs, routing_decisions, routing_policies,
      unresolved_operations, idempotency_guard_events, provider_events, webhook_rejections,
      circuit_breaker_events, health_windows, runs, app_users, experiments, experiment_arms
      restart identity cascade`;
    for (const m of [NOVA, OTHER]) {
      await sql`insert into merchants (merchant_id, name, margin_bps, config_version)
        values (${m.merchant_id}, ${m.merchant_id}, 3000, 'test')`;
    }
    await sql`insert into api_keys (key_id, merchant_id, environment, hashed_key, prefix) values
      ('key_nova', ${NOVA.merchant_id}, 'simulation', ${keys.nova.hash}, ${keys.nova.prefix}),
      ('key_other', ${OTHER.merchant_id}, 'simulation', ${keys.other.hash}, ${keys.other.prefix})`;
    const rows: Array<[Scope, SyntheticCredential]> = [
      ...creds.map((c) => [NOVA, c] as [Scope, SyntheticCredential]),
      [OTHER, otherCred],
    ];
    const customers = new Map<string, [Scope, SyntheticCredential]>();
    for (const r of rows) customers.set(`${r[0].merchant_id}:${r[1].customer_id}`, r);
    await sql`insert into customers ${sql(
      [...customers.values()].map(([s, c]) => ({
        customer_id: s === OTHER ? `${c.customer_id}_other` : c.customer_id,
        merchant_id: s.merchant_id,
        environment: s.environment,
        home_country: c.issuer_country,
      })),
    )}`;
    await sql`insert into credentials ${sql(
      rows.map(([s, c]) => ({
        ...toCredentialRow(c),
        credential_id: s === OTHER ? `${c.credential_id}_other` : c.credential_id,
        customer_id: s === OTHER ? `${c.customer_id}_other` : c.customer_id,
        merchant_id: s.merchant_id,
        environment: s.environment,
      })),
    )}`;
  } finally {
    await sql.end();
  }
}

/** Default harness policy: the M3/M4 behaviour (static preference, no failover). */
export const STATIC_NO_FAILOVER: PolicyDraft = {
  strategy: "static_primary",
  margin_bps: 3000,
  allowed_processors: ["psp_a", "psp_b", "psp_c"],
  processor_rules: [],
  retry_budget: 0,
  notes: null,
};

export function policyRow(
  scope: Scope,
  version: number,
  draft: PolicyDraft,
  status: RoutingPolicyRow["status"],
  at = "2026-11-01T00:00:00.000Z",
): RoutingPolicyRow {
  return {
    ...draft,
    ...scope,
    policy_id: policyIdFor(scope, version),
    version,
    status,
    based_on: null,
    created_by: "test",
    created_at: at,
    activated_by: status === "draft" ? null : "test",
    activated_at: status === "draft" ? null : at,
    archived_at: status === "archived" ? at : null,
  };
}

/** Synthetic session-signing secret for tests only. */
export const TEST_SESSION_SECRET = "sess_test_synthetic_not_a_secret_0000000000000";

/** A signed session cookie header for a seeded test user. */
export function sessionHeader(h: Harness, userId: string): string {
  return `${SESSION_COOKIE}=${signSession(userId, TEST_SESSION_SECRET, h.clock.now().getTime())}`;
}

export interface HarnessOptions {
  credentialCount?: number;
  model?: EstimatorModel;
  /** Active policy for NOVA; null = no policy (built-in default applies). */
  policy?: PolicyDraft | null;
  /** M6: enable health monitoring + circuit breakers (optionally with a custom config). */
  health?: boolean | BreakerConfig;
  /** M6: scenario windows (outages, degradation) for the simulated providers. */
  windows?: ConditionWindow[];
  /** M7: tag this service's payments and operations with a run (created by the harness). */
  runId?: string;
  /** M8b: attach background experiment jobs (trained model, real runner) to this store. */
  experiments?: boolean;
  /** ADR-045: public demo restrictions (no mutations except simulated payments; rate limits). */
  publicDemo?: boolean;
}

/** Synthetic webhook signing secrets used by the harness (not real credentials). */
export const TEST_WEBHOOK_SECRETS: Record<ProviderId, string> = {
  psp_a: "whsec_test_psp_a_synthetic",
  psp_b: "whsec_test_psp_b_synthetic",
  psp_c: "whsec_test_psp_c_synthetic",
};

export interface Harness {
  handler: (req: Request) => Promise<Response>;
  recover: (opts?: { limit?: number }) => Promise<RecoverySummary>;
  /** Arm a one-shot simulated crash at `point` (optionally only for the n-th occurrence). */
  crashAt(point: FaultPoint, occurrence?: number): void;
  store: PaymentStore;
  clock: VirtualClock;
  key: string;
  otherKey: string;
  credentials: SyntheticCredential[];
  otherCredentialId: string;
  scenario: Scenario;
  processors: Record<ProviderId, SimulatedProcessor>;
  /** Make the next created payment use this id (so injections can target it). */
  nextPaymentId(id: string): void;
  inject(paymentId: string, provider: ProviderId | "*", injection: Injection): void;
  service: PaymentService;
  health: HealthMonitor | null;
  /** Simulated webhook delivery channels (delays, duplicates, reordering) per provider. */
  channels: Record<ProviderId, EventDeliveryChannel>;
  /** Deliver every webhook due now through the real HTTP handler. */
  deliverWebhooks(): Promise<Array<{ envelope: DeliveryEnvelope; status: number; body: unknown }>>;
  /** M8b: experiment jobs (only with `experiments: true`). */
  jobs: ReturnType<typeof createExperimentJobs> | null;
  close(): Promise<void>;
}

export async function makeHarness(
  kind: StoreKind,
  opts: HarnessOptions | number = {},
): Promise<Harness> {
  const o: HarnessOptions = typeof opts === "number" ? { credentialCount: opts } : opts;
  const credentialCount = o.credentialCount ?? 300;
  const model = o.model ?? emptyModel(0.9);
  const policy = o.policy === undefined ? STATIC_NO_FAILOVER : o.policy;
  const pop = smallPopulation();
  const credentials = pop.credentials.slice(0, credentialCount);
  const otherCred = pop.credentials[credentialCount]!;
  const nova = generateTestApiKey();
  const other = generateTestApiKey();

  let store: PaymentStore;
  let close = async () => {};
  if (kind === "memory") {
    const mem = new MemoryPaymentStore();
    mem.addApiKey(nova.hash, { ...NOVA, key_id: "key_nova", prefix: nova.prefix });
    mem.addApiKey(other.hash, { ...OTHER, key_id: "key_other", prefix: other.prefix });
    for (const c of credentials) mem.addCredential(NOVA, toCredentialRow(c));
    mem.addCredential(OTHER, {
      ...toCredentialRow(otherCred),
      credential_id: `${otherCred.credential_id}_other`,
    });
    store = mem;
  } else {
    if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL not set");
    await seedPostgres(TEST_DATABASE_URL, credentials, otherCred, { nova, other });
    const pg = PostgresPaymentStore.connect(TEST_DATABASE_URL, { max: 5 });
    store = pg;
    close = () => pg.close();
  }

  const clock = new VirtualClock("2026-11-05T10:00:00.000Z");
  const scenario: Scenario = {
    scenario_id: "api-test",
    version: "api-test.v1",
    seed: 42,
    injections: {},
    windows: o.windows ?? [],
  };
  const world = new HiddenWorld(scenario, SYNTHETIC_FX_V1, pop.credentials);
  const processors = {
    psp_a: new SimulatedProcessor({ providerId: "psp_a", world, clock }),
    psp_b: new SimulatedProcessor({ providerId: "psp_b", world, clock }),
    psp_c: new SimulatedProcessor({ providerId: "psp_c", world, clock }),
  };
  // M7b: the same SimulationControls port the server wires, over the harness world. Scenario
  // injections are bound to one payment's FIRST authorization (as in simulator/runtime).
  const bound = new Map<string, Injection>();
  for (const [pid, proc] of Object.entries(processors) as Array<[ProviderId, SimulatedProcessor]>) {
    const original = proc.authorize.bind(proc);
    proc.authorize = (request) => {
      const inj = request.authentication ? undefined : bound.get(request.merchant_reference);
      if (inj) {
        bound.delete(request.merchant_reference);
        scenario.injections![request.merchant_reference] = {
          ...(scenario.injections![request.merchant_reference] ?? {}),
          [pid]: inj,
        };
      }
      return original(request);
    };
  }
  scenario.windows ??= [];
  const nowIso = () => clock.now().toISOString();
  const simulation: SimulationControls = {
    activeWindows: () =>
      scenario
        .windows!.filter((w) => w.start <= nowIso() && w.end > nowIso())
        .map((w) => ({
          name: w.name,
          provider: w.provider as never,
          start: w.start,
          end: w.end,
        })),
    startCondition: (provider, preset, durationMs) => {
      const w: ConditionWindow = {
        name: `manual_${preset}`,
        provider,
        start: nowIso(),
        end: new Date(clock.now().getTime() + durationMs).toISOString(),
        conditions: CONDITION_PRESET_DEFS[preset],
      };
      scenario.windows!.push(w);
      return { name: w.name, provider, start: w.start, end: w.end };
    },
    clearConditions: () => {
      let n = 0;
      for (const w of scenario.windows!)
        if (w.end > nowIso()) {
          w.end = nowIso();
          n++;
        }
      return n;
    },
    bindScenario: (paymentId, s) => bound.set(paymentId, SCENARIO_INJECTIONS[s]),
  };
  const queued: string[] = [];
  let counter = 0;
  if (policy) await store.insertPolicy(policyRow(NOVA, 1, policy, "active"));
  if (o.runId) {
    await store.insertRun({
      ...NOVA,
      run_id: o.runId,
      kind: "experiment",
      label: "harness run",
      scenario: null,
      seed: null,
      manifest: {},
      created_at: clock.now().toISOString(),
      completed_at: null,
    });
  }
  let armed: { point: FaultPoint; remaining: number } | null = null;
  const health = o.health
    ? new HealthMonitor(
        clock,
        o.health === true ? BREAKER_V1 : o.health,
        (pid) => `acct_nova_${pid}`,
      )
    : null;
  const channels = Object.fromEntries(
    (Object.keys(processors) as ProviderId[]).map((pid) => [
      pid,
      new EventDeliveryChannel(processors[pid], scenario, clock, TEST_WEBHOOK_SECRETS[pid]),
    ]),
  ) as Record<ProviderId, EventDeliveryChannel>;
  const jobs = o.experiments
    ? createExperimentJobs({
        store,
        model: loadModelFile(DEFAULT_MODEL_PATH, NOVACOMMERCE_V1.no_history_approval_probability!),
        latency: loadLatencyFile(DEFAULT_LATENCY_PATH),
        software: () => ({ commit: "test", dirty: true }),
        yieldEvery: 50,
      })
    : null;
  const service = createPaymentService({
    store,
    ...(jobs ? { experiments: jobs } : {}),
    processors,
    registry: CAPABILITY_REGISTRY_V1,
    pricing: PRICING_BOOK_V1,
    fx: SYNTHETIC_FX_V1,
    model,
    preferenceFor: () => NOVACOMMERCE_V1.processor_preference,
    marginBpsFor: () => NOVACOMMERCE_V1.contribution_margin_bps,
    clock,
    newId: (prefix) =>
      prefix === "pay" && queued.length
        ? queued.shift()!
        : `${prefix}_t${(++counter).toString(36)}${randomUUID().slice(0, 8)}`,
    customerAuthentication: (p, id, succeed) => processors[p].completeAuthentication(id, succeed),
    ...(health ? { health } : {}),
    webhookSecrets: TEST_WEBHOOK_SECRETS,
    sessionSecret: TEST_SESSION_SECRET,
    simulation,
    ...(o.runId ? { runId: o.runId } : {}),
    ...(o.publicDemo ? { publicDemo: true } : {}),
    faults: (point) => {
      if (armed && armed.point === point && --armed.remaining === 0) {
        armed = null;
        throw new SimulatedCrash(point);
      }
    },
  });
  const handler = service.handle;
  for (const u of DEMO_USERS) {
    await store.insertUser({
      ...NOVA,
      ...u,
      created_at: clock.now().toISOString(),
      disabled_at: null,
    });
  }
  await store.insertUser({
    ...OTHER,
    user_id: "usr_other_admin",
    display_name: "Other merchant admin",
    role: "admin",
    created_at: clock.now().toISOString(),
    disabled_at: null,
  });

  const deliverWebhooks = async () => {
    const out: Array<{ envelope: DeliveryEnvelope; status: number; body: unknown }> = [];
    const due = (Object.keys(channels) as ProviderId[])
      .flatMap((pid) => channels[pid].deliverDue())
      .sort(
        (a, b) =>
          a.deliver_at.localeCompare(b.deliver_at) || a.delivery_id.localeCompare(b.delivery_id),
      );
    for (const envelope of due) {
      const res = await handler(
        new Request(`http://test/api/v1/webhooks/providers/${envelope.provider_id}`, {
          method: "POST",
          headers: envelope.headers,
          body: envelope.raw_body,
        }),
      );
      out.push({ envelope, status: res.status, body: await res.json() });
    }
    return out;
  };

  return {
    handler,
    service,
    health,
    channels,
    deliverWebhooks,
    recover: service.recover,
    crashAt: (point, occurrence = 1) => {
      armed = { point, remaining: occurrence };
    },
    store,
    clock,
    key: nova.key,
    otherKey: other.key,
    credentials,
    otherCredentialId: `${otherCred.credential_id}_other`,
    scenario,
    processors,
    nextPaymentId: (id) => queued.push(id),
    inject: (paymentId, provider, injection) => {
      scenario.injections![paymentId] = {
        ...(scenario.injections![paymentId] ?? {}),
        [provider]: injection,
      };
    },
    jobs,
    close,
  };
}

/** Credential whose first eligible processor (static preference) is `provider`. */
export function credentialRoutedTo(
  h: Harness,
  provider: ProviderId,
  currency = "USD",
  amount_minor = 10_000,
) {
  return h.credentials.find((c) => {
    if (c.status !== "active") return false;
    const r = evaluateEligibility(
      {
        merchant_id: NOVA.merchant_id,
        amount_minor,
        currency: currency as CurrencyCode,
        channel: "ecommerce",
        capture_method: "manual",
        credential: toCredentialRow(c),
        allowed: [...NOVACOMMERCE_V1.processor_preference],
      },
      { registry: CAPABILITY_REGISTRY_V1, fx: SYNTHETIC_FX_V1 },
    );
    return r.eligible[0]?.processor_id === provider;
  });
}

export function post(
  path: string,
  key: string | null,
  body: unknown,
  idem?: string,
  extra: Record<string, string> = {},
) {
  return new Request(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...(idem ? { "idempotency-key": idem } : {}),
      ...extra,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export function get(path: string, key: string | null) {
  return new Request(`${BASE}${path}`, {
    headers: key ? { authorization: `Bearer ${key}` } : {},
  });
}

declare global {
  // Test-only convenience: response bodies are asserted structurally, so treat them as any.
  interface Response {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    json(): Promise<any>;
  }
}

/** Credential eligible on ALL `providers` (in this order first), for failover tests. */
export function credentialWithRoutes(
  h: Harness,
  providers: ProviderId[],
  currency = "USD",
  amount_minor = 10_000,
) {
  return h.credentials.find((c) => {
    if (c.status !== "active") return false;
    const r = evaluateEligibility(
      {
        merchant_id: NOVA.merchant_id,
        amount_minor,
        currency: currency as CurrencyCode,
        channel: "ecommerce",
        capture_method: "manual",
        credential: toCredentialRow(c),
        allowed: [...NOVACOMMERCE_V1.processor_preference],
      },
      { registry: CAPABILITY_REGISTRY_V1, fx: SYNTHETIC_FX_V1 },
    );
    const ids = r.eligible.map((e) => e.processor_id);
    return providers.every((p, i) => ids[i] === p);
  });
}
