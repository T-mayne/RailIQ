import "server-only";
import { createPaymentService, type RecoverySummary } from "../lib/api/payments-api.ts";
import { systemClock } from "../lib/clock.ts";
import { loadServerEnv } from "../lib/config/env.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import { PRICING_BOOK_V1 } from "../lib/pricing/agreements.ts";
import { PostgresPaymentStore } from "../lib/store/postgres.ts";
import { localSimulation, type LocalSimulation } from "../simulator/runtime/local-world.ts";
import { loadApprovalModel, loadLatencyModel } from "./model.ts";

/**
 * Composition root for the Next.js server: the only place where RailIQ (lib/) and the
 * simulated providers (simulator/) are wired together at runtime. Server-only.
 *
 * The simulated providers keep their state in THIS process, so recovery and simulated fault
 * control run here too (via /api/internal/*), not in a separate CLI process.
 */
type Handler = (req: Request) => Promise<Response>;
interface Runtime {
  handle: Handler;
  recover: (opts?: { limit?: number }) => Promise<RecoverySummary>;
  simulation: LocalSimulation;
  adminToken: string | undefined;
}
let runtime: Runtime | undefined;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

function getRuntime(): Runtime | null {
  if (runtime) return runtime;
  const env = loadServerEnv();
  if (!env.DATABASE_URL) return null;
  const simulation = localSimulation(systemClock);
  const service = createPaymentService({
    store: PostgresPaymentStore.connect(env.DATABASE_URL),
    processors: simulation.processors,
    registry: CAPABILITY_REGISTRY_V1,
    pricing: PRICING_BOOK_V1,
    fx: SYNTHETIC_FX_V1,
    model: loadApprovalModel(),
    latency: loadLatencyModel(),
    preferenceFor: () => NOVACOMMERCE_V1.processor_preference,
    marginBpsFor: () => NOVACOMMERCE_V1.contribution_margin_bps,
    clock: systemClock,
    customerAuthentication: simulation.completeAuthentication,
  });
  runtime = { ...service, simulation, adminToken: env.RAILIQ_ADMIN_TOKEN };
  return runtime;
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
  return r ? r.handle : async () => notConfigured();
}

/**
 * Simulation-only internal endpoints, authenticated with RAILIQ_ADMIN_TOKEN (never a merchant
 * key). Disabled entirely when the token is not configured.
 *   POST /api/internal/recover                 -> run recovery once (expired leases + queue)
 *   POST /api/internal/simulation/faults       -> {provider: "psp_a"|...|"*", kind} arm one fault
 */
export async function handleInternal(req: Request): Promise<Response> {
  const r = getRuntime();
  if (!r) return notConfigured();
  if (!r.adminToken)
    return json(404, {
      error: { code: "route_not_found", message: "No such endpoint", retryable: false },
    });
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${r.adminToken}`) {
    return json(401, {
      error: { code: "unauthenticated", message: "Admin token required", retryable: false },
    });
  }
  const path = new URL(req.url).pathname.replace(/\/+$/, "");
  if (req.method === "POST" && path === "/api/internal/recover") {
    return json(200, await r.recover({ limit: 500 }));
  }
  if (req.method === "POST" && path === "/api/internal/simulation/faults") {
    const body = (await req.json().catch(() => null)) as {
      provider?: string;
      kind?: string;
    } | null;
    const providers = ["psp_a", "psp_b", "psp_c", "*"];
    const kinds = [
      "technical_failure",
      "provider_outage",
      "approved_then_response_lost",
      "request_lost",
      "authentication_required",
    ];
    if (!body || !providers.includes(body.provider ?? "") || !kinds.includes(body.kind ?? "")) {
      return json(400, {
        error: {
          code: "validation_error",
          message: `provider in ${providers.join("|")}, kind in ${kinds.join("|")}`,
          retryable: false,
        },
      });
    }
    r.simulation.armFault(body.provider as never, { kind: body.kind } as never);
    return json(200, {
      armed: { provider: body.provider, kind: body.kind },
      pending: r.simulation.pendingFaults(),
    });
  }
  return json(404, {
    error: { code: "route_not_found", message: "No such endpoint", retryable: false },
  });
}
