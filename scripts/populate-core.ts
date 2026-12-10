/**
 * Drive synthetic traffic through the REAL payment service into a store (M7, decision E).
 * Same code path as the live API: routing, policies, retries, breakers, webhooks, recovery and
 * captures. Virtual time; deterministic for a given (seed, scenario, count, start). Every
 * payment is tagged with the run id so dashboards can scope to it.
 */
import { createPaymentService } from "../lib/api/payments-api.ts";
import { VirtualClock } from "../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import type { EstimatorModel } from "../lib/estimation/hierarchical.ts";
import type { LatencyModel } from "../lib/estimation/latency.ts";
import { BREAKER_V1 } from "../lib/health/breaker.ts";
import { HealthMonitor } from "../lib/health/monitor.ts";
import type { ProviderId } from "../lib/payments/types.ts";
import { PRICING_BOOK_V1 } from "../lib/pricing/agreements.ts";
import { rngFor } from "../lib/random/seeded.ts";
import type { PaymentStore, RunRow, Scope } from "../lib/store/types.ts";
import { generatePopulation } from "../simulator/generators/population.ts";
import {
  LOCAL_WORLD,
  localSimulation,
  localWorldPopulation,
} from "../simulator/runtime/local-world.ts";
import { SCENARIOS } from "../simulator/scenarios/library.ts";

export interface PopulateOptions {
  store: PaymentStore;
  scope: Scope;
  /** A merchant test API key that exists in the store for `scope`. */
  apiKey: string;
  model: EstimatorModel;
  latency: LatencyModel;
  scenario: keyof typeof SCENARIOS;
  seed: number;
  payments: number;
  /** Start of the traffic window (UTC); requests are spread over `days`. */
  start: string;
  days: number;
  capture_share: number;
  authentication_completion: number;
  log?: (msg: string) => void;
}

export function runIdFor(
  o: Pick<PopulateOptions, "scenario" | "seed" | "payments" | "start" | "days">,
) {
  const day = o.start.slice(0, 10).replaceAll("-", "");
  return `run_pop_${o.scenario}_s${o.seed}_n${o.payments}_${day}_d${o.days}`.toLowerCase();
}

const SIM_SECRETS: Record<ProviderId, string> = {
  psp_a: "whsec_populate_psp_a_synthetic",
  psp_b: "whsec_populate_psp_b_synthetic",
  psp_c: "whsec_populate_psp_c_synthetic",
};

export async function populate(o: PopulateOptions) {
  const runId = runIdFor(o);
  if (await o.store.getRun(o.scope, runId)) {
    throw new Error(
      `run ${runId} already exists (same arguments = same run); use another seed or reset the database`,
    );
  }
  const local = localWorldPopulation();
  const pop = generatePopulation({
    ...LOCAL_WORLD,
    requestCount: o.payments,
    customerCount: local.customers.length,
    stream: {
      label: `populate.v1.${o.seed}`,
      start: o.start,
      days: o.days,
      idPrefix: `${runId.replace(/^run_/, "pay_")}_`,
    },
  });
  if (JSON.stringify(pop.credentials) !== JSON.stringify(local.credentials)) {
    throw new Error("populate stream must reuse the seeded credentials exactly");
  }
  const requests = [...pop.requests].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const scenario = SCENARIOS[o.scenario];
  const clock = new VirtualClock(requests[0]?.created_at ?? o.start);
  const sim = localSimulation(clock, SIM_SECRETS, { ...scenario, seed: o.seed });
  const health = new HealthMonitor(clock, BREAKER_V1, (p) => {
    const a = CAPABILITY_REGISTRY_V1.accounts.find(
      (x) => x.processor_id === p && x.merchant_id === o.scope.merchant_id,
    );
    return a?.account_id ?? p;
  });
  const ids = requests.map((r) => r.payment_id);
  let seq = 0;
  const service = createPaymentService({
    store: o.store,
    processors: sim.processors,
    registry: CAPABILITY_REGISTRY_V1,
    pricing: PRICING_BOOK_V1,
    fx: SYNTHETIC_FX_V1,
    model: o.model,
    latency: o.latency,
    preferenceFor: () => NOVACOMMERCE_V1.processor_preference,
    marginBpsFor: () => NOVACOMMERCE_V1.contribution_margin_bps,
    clock,
    customerAuthentication: sim.completeAuthentication,
    health,
    webhookSecrets: SIM_SECRETS,
    runId,
    newId: (prefix) =>
      prefix === "pay" ? ids.shift()! : `${prefix}_${runId.slice(8, 40)}_${(++seq).toString(36)}`,
  });
  const run: RunRow = {
    ...o.scope,
    run_id: runId,
    kind: "populate",
    label: `${o.payments} payments, ${o.scenario}, seed ${o.seed}`,
    scenario: scenario.version,
    seed: String(o.seed),
    manifest: {
      generator: "populate.v1",
      payments: o.payments,
      start: o.start,
      days: o.days,
      capture_share: o.capture_share,
      authentication_completion: o.authentication_completion,
      breaker: BREAKER_V1.version,
      model: o.model.model_version,
      latency_model: o.latency.model_version,
      pricing: PRICING_BOOK_V1.book_version,
      registry: CAPABILITY_REGISTRY_V1.version,
      fx: SYNTHETIC_FX_V1.id,
      world: pop.world_config_version,
    },
    created_at: requests[0]?.created_at ?? o.start,
    completed_at: null,
  };
  await o.store.insertRun(run);

  const call = (method: string, path: string, body: unknown, idem: string) =>
    service.handle(
      new Request(`http://populate/api/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${o.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": idem,
        },
        body: JSON.stringify(body),
      }),
    );
  const pump = async () => {
    for (const env of sim.deliverDue())
      await service.handle(
        new Request(`http://populate/api/v1/webhooks/providers/${env.provider_id}`, {
          method: "POST",
          headers: env.headers,
          body: env.raw_body,
        }),
      );
    await service.tick();
  };

  const http: Record<string, number> = {};
  let nextPump = Date.parse(clock.now().toISOString()) + 10_000;
  let done = 0;
  for (const r of requests) {
    while (nextPump <= Date.parse(r.created_at)) {
      clock.advanceTo(new Date(nextPump).toISOString());
      await pump();
      nextPump += 10_000;
    }
    clock.advanceTo(r.created_at);
    const res = await call(
      "POST",
      "/payments",
      {
        order_id: `order_${r.payment_id}`,
        amount_minor: r.amount_minor,
        currency: r.currency,
        credential_id: r.credential_id,
      },
      `idem_${r.payment_id}`,
    );
    http[res.status] = (http[res.status] ?? 0) + 1;
    const body = (await res.json()) as { id?: string; status?: string };
    const rng = rngFor(o.seed, "populate_followup", r.payment_id);
    if (body.status === "requires_action" && rng.chance(o.authentication_completion)) {
      const ok = rng.chance(0.85);
      await call(
        "POST",
        `/payments/${body.id}/authentication`,
        { simulated_result: ok ? "succeeded" : "failed" },
        `auth_${r.payment_id}`,
      );
    }
    const now = await o.store.getPayment(o.scope, r.payment_id);
    if (now?.status === "authorized" && rng.chance(o.capture_share)) {
      await call("POST", `/payments/${r.payment_id}/capture`, {}, `cap_${r.payment_id}`);
    }
    if (++done % 2_000 === 0) o.log?.(`${done}/${requests.length} payments`);
  }
  for (let i = 0; i < 180; i++) {
    clock.advance(10_000);
    await pump();
  }
  const finishedAt = clock.now().toISOString();
  await o.store.completeRun(runId, { ...run.manifest, http, finished_at: finishedAt }, finishedAt);
  return {
    run_id: runId,
    payments: requests.length,
    http,
    first: requests[0]?.created_at,
    last: requests.at(-1)?.created_at,
  };
}
