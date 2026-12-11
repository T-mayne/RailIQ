import "server-only";
import { createHmac } from "node:crypto";
import { createPaymentService, type PaymentService } from "../lib/api/payments-api.ts";
import { systemClock } from "../lib/clock.ts";
import { loadServerEnv } from "../lib/config/env.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import { BREAKER_V1 } from "../lib/health/breaker.ts";
import { HealthMonitor } from "../lib/health/monitor.ts";
import { LIVE_RUN_ID } from "../lib/auth/session.ts";
import type { ProviderId } from "../lib/payments/types.ts";
import { PRICING_BOOK_V1 } from "../lib/pricing/agreements.ts";
import { PostgresPaymentStore } from "../lib/store/postgres.ts";
import { localSimulation, type LocalSimulation } from "../simulator/runtime/local-world.ts";
import { CONDITION_PRESET_DEFS, simulationControls } from "../simulator/runtime/controls.ts";
import { createExperimentJobs } from "../simulator/lab/jobs.ts";
import { softwareFingerprint } from "../simulator/lab/software.ts";
import { loadApprovalModel, loadLatencyModel } from "./model.ts";

/**
 * Composition root for the Next.js server: the only place where RailIQ (lib/) and the
 * simulated providers (simulator/) are wired together at runtime. Server-only.
 *
 * The simulated providers, the circuit breakers and the webhook delivery channels keep their
 * state in THIS process, so recovery, the background worker and simulation controls run here
 * too (via /api/internal/*), not in a separate CLI process. Single instance only (ADR-031).
 */
type Handler = (req: Request) => Promise<Response>;
interface Runtime {
  service: PaymentService;
  store: PostgresPaymentStore;
  health: HealthMonitor;
  simulation: LocalSimulation;
  adminToken: string | undefined;
  worker: {
    intervalMs: number;
    running: boolean;
    passes: number;
    last: unknown;
    lastError: string | null;
  };
}
/**
 * ONE runtime per process. Next.js evaluates this module separately for each bundle
 * (instrumentation, route handlers, server components), so a module-level variable would give
 * each bundle its own simulated world, breakers and background worker: an API call and a page
 * render would then see different in-memory state (found during M7b: an outage started via the
 * API was invisible to the Processors page). The singleton lives on globalThis instead.
 */
const RUNTIME_KEY = Symbol.for("railiq.runtime.v1");
type RuntimeHolder = { [RUNTIME_KEY]?: Runtime };
const holder = globalThis as unknown as RuntimeHolder;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** Per-provider synthetic signing secrets derived from one base secret (never real credentials). */
function webhookSecrets(base: string | undefined): Partial<Record<ProviderId, string>> {
  if (!base) return {};
  const ids: ProviderId[] = ["psp_a", "psp_b", "psp_c"];
  return Object.fromEntries(
    ids.map((id) => [id, createHmac("sha256", base).update(id).digest("hex")]),
  );
}

function getRuntime(): Runtime | null {
  const existing = holder[RUNTIME_KEY];
  if (existing) return existing;
  const env = loadServerEnv();
  if (!env.DATABASE_URL) return null;
  const secrets = webhookSecrets(env.RAILIQ_SIM_WEBHOOK_SECRET);
  const simulation = localSimulation(systemClock, secrets);
  const accounts = new Map(
    CAPABILITY_REGISTRY_V1.accounts
      .filter((a) => a.merchant_id === NOVACOMMERCE_V1.merchant_id)
      .map((a) => [a.processor_id, a.account_id]),
  );
  const health = new HealthMonitor(systemClock, BREAKER_V1, (p) => accounts.get(p) ?? p);
  const store = PostgresPaymentStore.connect(env.DATABASE_URL);
  const model = loadApprovalModel();
  const latency = loadLatencyModel();
  const experiments = createExperimentJobs({
    store,
    model,
    latency,
    software: () => softwareFingerprint(),
    yieldEvery: 50,
    log: (line) => console.log(JSON.stringify({ level: "info", component: "experiments", line })),
  });
  void experiments.recoverInterrupted(new Date().toISOString()).then(
    (ids) =>
      ids.length &&
      console.log(JSON.stringify({ level: "warn", component: "experiments", marked_failed: ids })),
    () => {},
  );
  const service = createPaymentService({
    store,
    processors: simulation.processors,
    registry: CAPABILITY_REGISTRY_V1,
    pricing: PRICING_BOOK_V1,
    fx: SYNTHETIC_FX_V1,
    model,
    latency,
    experiments,
    preferenceFor: () => NOVACOMMERCE_V1.processor_preference,
    marginBpsFor: () => NOVACOMMERCE_V1.contribution_margin_bps,
    clock: systemClock,
    customerAuthentication: simulation.completeAuthentication,
    health,
    webhookSecrets: secrets,
    runId: LIVE_RUN_ID,
    simulation: simulationControls(simulation),
    publicDemo: env.RAILIQ_DEPLOYMENT === "public_demo",
    ...(env.RAILIQ_PUBLIC_ORIGIN ? { allowedOrigins: [env.RAILIQ_PUBLIC_ORIGIN] } : {}),
    ...(env.RAILIQ_SESSION_SECRET ? { sessionSecret: env.RAILIQ_SESSION_SECRET } : {}),
  });
  const runtime: Runtime = {
    service,
    store,
    health,
    simulation,
    adminToken: env.RAILIQ_ADMIN_TOKEN,
    worker: {
      intervalMs: env.RAILIQ_WORKER_INTERVAL_MS,
      running: false,
      passes: 0,
      last: null,
      lastError: null,
    },
  };
  holder[RUNTIME_KEY] = runtime;
  startWorker(runtime);
  return runtime;
}

/** One background pass: deliver due simulated webhooks over the real handler, then tick(). */
async function workerPass(r: Runtime) {
  if (r.worker.running) return { skipped: "previous pass still running" };
  r.worker.running = true;
  try {
    const delivered: Record<number, number> = {};
    for (const env of r.simulation.deliverDue()) {
      const res = await r.service.handle(
        new Request(`http://internal/api/v1/webhooks/providers/${env.provider_id}`, {
          method: "POST",
          headers: env.headers,
          body: env.raw_body,
        }),
      );
      delivered[res.status] = (delivered[res.status] ?? 0) + 1;
    }
    const tick = await r.service.tick();
    r.worker.passes += 1;
    r.worker.last = { at: new Date().toISOString(), webhooks_delivered: delivered, ...tick };
    r.worker.lastError = null;
    return r.worker.last;
  } catch (e) {
    r.worker.lastError = e instanceof Error ? e.message : "worker error";
    console.error(
      JSON.stringify({ level: "error", component: "worker", error: r.worker.lastError }),
    );
    return { error: r.worker.lastError };
  } finally {
    r.worker.running = false;
  }
}

function startWorker(r: Runtime) {
  if (!r.worker.intervalMs) return;
  const timer = setInterval(() => void workerPass(r), r.worker.intervalMs);
  timer.unref?.();
}

/** Called from instrumentation.ts so the worker starts with the server, not on first request. */
export function bootRuntime(): void {
  getRuntime();
}

const notConfigured = () =>
  json(503, {
    error: {
      code: "database_not_configured",
      message: "Set DATABASE_URL in .env.local (see README: local database)",
      retryable: false,
    },
  });

export function getApiHandler(): Handler {
  const r = getRuntime();
  return r ? r.service.handle : async () => notConfigured();
}

const PRESETS: Record<string, (typeof CONDITION_PRESET_DEFS)[keyof typeof CONDITION_PRESET_DEFS]> =
  CONDITION_PRESET_DEFS;

/**
 * Simulation-only internal endpoints, authenticated with RAILIQ_ADMIN_TOKEN (never a merchant
 * key). Disabled entirely when the token is not configured.
 *   POST /api/internal/recover                 run recovery once (expired leases + queue)
 *   POST /api/internal/tick                    run one worker pass now
 *   POST /api/internal/health                  breaker states, window metrics, recent transitions
 *   POST /api/internal/events/replay           {provider, event_id} re-run a stored event
 *   POST /api/internal/simulation/faults       {provider, kind} arm one fault on the next auth
 *   POST /api/internal/simulation/scenario     {provider, preset: outage|degraded|slow|clear, duration_s}
 */
export async function handleInternal(req: Request): Promise<Response> {
  const r = getRuntime();
  if (!r) return notConfigured();
  const notFound = () =>
    json(404, {
      error: { code: "route_not_found", message: "No such endpoint", retryable: false },
    });
  if (!r.adminToken) return notFound();
  if ((req.headers.get("authorization") ?? "") !== `Bearer ${r.adminToken}`) {
    return json(401, {
      error: { code: "unauthenticated", message: "Admin token required", retryable: false },
    });
  }
  const bad = (message: string) =>
    json(400, { error: { code: "validation_error", message, retryable: false } });
  const path = new URL(req.url).pathname.replace(/\/+$/, "");
  if (req.method !== "POST") return notFound();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const providers = ["psp_a", "psp_b", "psp_c", "*"];
  switch (path) {
    case "/api/internal/recover":
      return json(200, await r.service.recover({ limit: 500 }));
    case "/api/internal/tick":
      return json(200, await workerPass(r));
    case "/api/internal/health":
      return json(200, {
        breaker_config: r.health.config,
        scopes: r.health.snapshot(),
        recent_transitions: await r.store.listBreakerEvents(20, LIVE_RUN_ID),
        active_windows: r.simulation.activeWindows(),
        worker: {
          interval_ms: r.worker.intervalMs,
          passes: r.worker.passes,
          last: r.worker.last,
          last_error: r.worker.lastError,
        },
      });
    case "/api/internal/events/replay": {
      if (
        !["psp_a", "psp_b", "psp_c"].includes(String(body.provider)) ||
        typeof body.event_id !== "string"
      )
        return bad("provider (psp_a|psp_b|psp_c) and event_id required");
      return json(200, await r.service.replayEvent(body.provider as ProviderId, body.event_id));
    }
    case "/api/internal/simulation/faults": {
      const kinds = [
        "technical_failure",
        "provider_outage",
        "approved_then_response_lost",
        "request_lost",
        "authentication_required",
      ];
      if (!providers.includes(String(body.provider)) || !kinds.includes(String(body.kind)))
        return bad(`provider in ${providers.join("|")}, kind in ${kinds.join("|")}`);
      r.simulation.armFault(body.provider as never, { kind: body.kind } as never);
      return json(200, {
        armed: { provider: body.provider, kind: body.kind },
        pending: r.simulation.pendingFaults(),
      });
    }
    case "/api/internal/simulation/scenario": {
      if (body.preset === "clear") return json(200, { cleared: r.simulation.clearWindows() });
      const preset = PRESETS[String(body.preset)];
      const seconds = Number(body.duration_s ?? 600);
      if (
        !providers.includes(String(body.provider)) ||
        !preset ||
        !(seconds > 0 && seconds <= 86_400)
      )
        return bad(
          `provider in ${providers.join("|")}, preset in ${Object.keys(PRESETS).join("|")}|clear, duration_s 1..86400`,
        );
      const w = r.simulation.startWindow(
        body.provider as never,
        preset,
        seconds * 1000,
        `manual_${body.preset}`,
      );
      return json(200, { started: w });
    }
  }
  return notFound();
}
