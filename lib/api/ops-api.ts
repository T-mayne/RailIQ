import { z } from "zod";
import type { Permission, Principal } from "../auth/session.ts";
import type { CapabilityRegistry } from "../eligibility/registry.ts";
import type { HealthMonitor } from "../health/monitor.ts";
import { Currency, ProviderId, type ProviderId as ProviderIdT } from "../payments/types.ts";
import { validatePolicy, type RoutingPolicyRow } from "../policies/policy.ts";
import {
  activatePolicyVersion,
  createPolicyDraft,
  PolicyError,
  rollbackPolicy,
} from "../policies/service.ts";
import type { PricingBook } from "../pricing/agreements.ts";
import type { Clock } from "../clock.ts";
import type { PaymentStore, Scope } from "../store/types.ts";
import { ApiError, parseWith, readJson, respond, type Ctx } from "./http.ts";

/**
 * M7b "operate" API: processors + health, simulation conditions, routing policy lifecycle,
 * route preview, audit log. Every mutation is permission-checked in the handler and audited.
 *
 * The simulator itself lives outside `lib/` (`simulator/`, wired by `server/`). This module only
 * sees the narrow `SimulationControls` port below, so hidden world parameters never reach it.
 */
export const CONDITION_PRESETS = ["outage", "degraded", "slow"] as const;
export type ConditionPreset = (typeof CONDITION_PRESETS)[number];

/** Per-payment scenarios the payment simulator can attach (bound to ONE payment id). */
export const SIMULATOR_SCENARIOS = [
  "provider_outage",
  "technical_failure",
  "insufficient_funds",
  "suspected_fraud",
  "authentication_required",
  "timeout_after_approval",
  "request_lost",
] as const;
export type SimulatorScenario = (typeof SIMULATOR_SCENARIOS)[number];
/** Metadata key the simulator uses on POST /payments (simulation environment only). */
export const SIMULATION_SCENARIO_KEY = "simulation_scenario";

export interface ConditionWindowView {
  name: string;
  provider: ProviderIdT | "*";
  start: string;
  end: string;
}

export interface SimulationControls {
  activeWindows(): ConditionWindowView[];
  startCondition(
    provider: ProviderIdT | "*",
    preset: ConditionPreset,
    durationMs: number,
  ): ConditionWindowView;
  clearConditions(): number;
  /** Bind a scenario to one payment, consumed by its first authorization only. */
  bindScenario(paymentId: string, scenario: SimulatorScenario): void;
}

export interface RoutePreviewInput {
  policy: RoutingPolicyRow;
  credential_id: string;
  amount_minor: number;
  currency: string;
}

export interface OpsDeps {
  store: PaymentStore;
  registry: CapabilityRegistry;
  pricing: PricingBook;
  clock: Clock;
  health?: HealthMonitor;
  simulation?: SimulationControls;
  authorize(req: Request, permission: Permission): Promise<Principal>;
  /** This service's run: the incident log shows only transitions its own clock produced. */
  runId: string | null;
  preview(scope: Scope, input: RoutePreviewInput): Promise<unknown>;
  activePolicy(scope: Scope): Promise<RoutingPolicyRow>;
}

const ConditionBody = z
  .object({
    provider: z.union([ProviderId, z.literal("*")]),
    preset: z.enum(CONDITION_PRESETS),
    duration_s: z.number().int().min(10).max(86_400).default(600),
  })
  .strict();

const PreviewBody = z
  .object({
    policy_id: z.string().optional(),
    draft: z.unknown().optional(),
    credential_id: z.string().regex(/^cred_[A-Za-z0-9_]+$/),
    amount_minor: z.number().int().positive().max(100_000_000),
    currency: Currency,
  })
  .strict();

const actorOf = (p: Principal) => p.user_id ?? `api_key:${p.key_id ?? "unknown"}`;
const scopeOf = (p: Principal): Scope => ({
  merchant_id: p.merchant_id,
  environment: p.environment,
});

function policyErr(e: unknown): never {
  if (e instanceof PolicyError) {
    if (e.code === "policy_not_found") throw new ApiError(404, "policy_not_found", e.message);
    if (e.code === "invalid_state") throw new ApiError(409, "invalid_state", e.message);
    throw new ApiError(400, "validation_error", e.message, false, null, { problems: e.problems });
  }
  throw e;
}

export function createOpsApi(deps: OpsDeps) {
  const now = () => deps.clock.now().toISOString();
  const audit = (p: Principal, action: string, entity: string, previous: unknown, next: unknown) =>
    deps.store.appendAudit({
      ...scopeOf(p),
      actor: actorOf(p),
      action,
      entity,
      previous,
      new: next,
      at: now(),
    });
  const simulation = (p: Principal) => {
    if (!deps.simulation || p.environment !== "simulation")
      throw new ApiError(404, "route_not_found", "Simulation controls are not available here");
    return deps.simulation;
  };
  const methodNotAllowed = (m: string) =>
    new ApiError(405, "method_not_allowed", `${m} not allowed here`);

  async function processors(req: Request, ctx: Ctx) {
    const p = await deps.authorize(req, "read");
    const scope = scopeOf(p);
    const at = now();
    const health = deps.health?.snapshot() ?? [];
    const rows = (Object.keys(deps.registry.processors) as ProviderIdT[]).map((id) => {
      const account = deps.registry.accounts.find(
        (a) => a.processor_id === id && a.merchant_id === scope.merchant_id,
      );
      const agreement = deps.pricing.agreements.find(
        (a) =>
          a.processor_id === id &&
          a.effective_from <= at &&
          (a.effective_to === null || at < a.effective_to),
      );
      return {
        processor_id: id,
        capability: deps.registry.processors[id],
        account: account ?? null,
        pricing: agreement ?? null,
        health: health.filter((h) => h.account_id === account?.account_id),
      };
    });
    const events = (await deps.store.listBreakerEvents(50, deps.runId)).filter((e) =>
      rows.some((r) => r.account?.account_id === e.account_id),
    );
    return respond(
      200,
      {
        versions: {
          registry: deps.registry.version,
          pricing_book: deps.pricing.book_version,
          breaker: deps.health?.config.version ?? null,
        },
        health_monitoring: Boolean(deps.health),
        processors: rows,
        breaker_events: events,
        simulation:
          deps.simulation && scope.environment === "simulation"
            ? {
                presets: CONDITION_PRESETS,
                active: deps.simulation.activeWindows(),
                unavailable: {
                  drift:
                    "live drift stays off; drift scenarios run as experiment arms (Experiments)",
                  fee_change:
                    "live pricing is versioned; the PSP B fee change runs as an experiment-only pricing option (Experiments)",
                },
              }
            : null,
        generated_at: at,
      },
      ctx,
    );
  }

  async function conditions(req: Request, ctx: Ctx) {
    if (req.method === "GET") {
      const p = await deps.authorize(req, "read");
      return respond(200, { active: simulation(p).activeWindows() }, ctx);
    }
    if (req.method === "POST") {
      const p = await deps.authorize(req, "control_simulation");
      const sim = simulation(p);
      const body = parseWith(ConditionBody, await readJson(req));
      const before = sim.activeWindows();
      const started = sim.startCondition(body.provider, body.preset, body.duration_s * 1000);
      await audit(p, "simulation.condition.start", `${body.provider}:${body.preset}`, before, {
        started,
      });
      return respond(201, { started, active: sim.activeWindows() }, ctx);
    }
    if (req.method === "DELETE") {
      const p = await deps.authorize(req, "control_simulation");
      const sim = simulation(p);
      const before = sim.activeWindows();
      const cleared = sim.clearConditions();
      await audit(p, "simulation.condition.clear", "*", before, { cleared });
      return respond(200, { cleared, active: sim.activeWindows() }, ctx);
    }
    throw methodNotAllowed(req.method);
  }

  async function policies(req: Request, ctx: Ctx) {
    if (req.method === "GET") {
      const p = await deps.authorize(req, "read");
      const scope = scopeOf(p);
      const all = await deps.store.listPolicies(scope);
      return respond(
        200,
        {
          data: all.sort((a, b) => b.version - a.version),
          effective: await deps.activePolicy(scope),
          locked_rules: [
            "Eligibility (currency, network, token, account, amount limits) is always applied first",
            "Credential compatibility and authentication requirements cannot be overridden",
            "Circuit-breaker health exclusions apply under every strategy",
            "An unresolved authorization is never rerouted; at most one retry after a confirmed failure",
          ],
        },
        ctx,
      );
    }
    if (req.method === "POST") {
      const p = await deps.authorize(req, "draft_policy");
      const row = await createPolicyDraft(
        deps.store,
        deps.registry,
        scopeOf(p),
        await readJson(req),
        actorOf(p),
        now(),
      ).catch(policyErr);
      await audit(p, "routing_policy.draft", row.policy_id, null, row);
      return respond(201, row, ctx);
    }
    throw methodNotAllowed(req.method);
  }

  async function policyAction(req: Request, ctx: Ctx, id: string, action: string) {
    if (req.method !== "POST") throw methodNotAllowed(req.method);
    const p = await deps.authorize(req, "activate_policy");
    const scope = scopeOf(p);
    if (action === "activate") {
      // The store writes the activation audit entry in the same transaction.
      const r = await activatePolicyVersion(deps.store, scope, id, actorOf(p), now()).catch(
        policyErr,
      );
      return respond(200, r, ctx);
    }
    const r = await rollbackPolicy(deps.store, deps.registry, scope, id, actorOf(p), now()).catch(
      policyErr,
    );
    await audit(p, "routing_policy.rollback", r.activated, { archived: r.archived }, r);
    return respond(200, r, ctx);
  }

  async function preview(req: Request, ctx: Ctx) {
    if (req.method !== "POST") throw methodNotAllowed(req.method);
    const p = await deps.authorize(req, "read");
    const scope = scopeOf(p);
    const body = parseWith(PreviewBody, await readJson(req));
    let policy: RoutingPolicyRow;
    if (body.draft !== undefined) {
      // Validate without storing: a preview never creates a version.
      const v = validatePolicy(body.draft, deps.registry);
      if (!v.policy)
        throw new ApiError(400, "validation_error", "Invalid policy", false, null, {
          problems: v.problems,
        });
      policy = {
        ...(await deps.activePolicy(scope)),
        ...v.policy,
        policy_id: "preview_draft",
        status: "draft",
      };
    } else if (body.policy_id) {
      const found = await deps.store.getPolicy(scope, body.policy_id);
      if (!found) throw new ApiError(404, "policy_not_found", `No policy ${body.policy_id}`);
      policy = found;
    } else {
      policy = await deps.activePolicy(scope);
    }
    const credential = await deps.store.getCredential(scope, body.credential_id);
    if (!credential) throw new ApiError(404, "credential_not_found", "Unknown credential");
    const result = await deps.preview(scope, {
      policy,
      credential_id: body.credential_id,
      amount_minor: body.amount_minor,
      currency: body.currency,
    });
    return respond(
      200,
      { policy_id: policy.policy_id, strategy: policy.strategy, ...(result as object) },
      ctx,
    );
  }

  async function auditLog(req: Request, ctx: Ctx) {
    if (req.method !== "GET") throw methodNotAllowed(req.method);
    const p = await deps.authorize(req, "read");
    const limit = Math.min(
      200,
      Math.max(1, Number(new URL(req.url).searchParams.get("limit") ?? 50) || 50),
    );
    return respond(200, { data: await deps.store.listAudit(scopeOf(p), limit) }, ctx);
  }

  async function credentials(req: Request, ctx: Ctx) {
    if (req.method !== "GET") throw methodNotAllowed(req.method);
    const p = await deps.authorize(req, "read");
    const url = new URL(req.url);
    const status = url.searchParams.get("status");
    if (status !== null && !["active", "expired"].includes(status))
      throw new ApiError(400, "validation_error", "status must be active or expired");
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
    const rows = await deps.store.listCredentials(scopeOf(p), {
      ...(status ? { status: status as "active" | "expired" } : {}),
      limit,
    });
    // Synthetic metadata only: there is no PAN, CVV or expiry anywhere in RailIQ.
    return respond(200, { data: rows }, ctx);
  }

  /** Returns null when the path is not an ops route. */
  async function route(req: Request, ctx: Ctx, path: string): Promise<Response | null> {
    if (path === "/api/v1/processors") {
      if (req.method !== "GET") throw methodNotAllowed(req.method);
      return processors(req, ctx);
    }
    if (path === "/api/v1/simulation/conditions") return conditions(req, ctx);
    if (path === "/api/v1/routing/policies") return policies(req, ctx);
    const pa = /^\/api\/v1\/routing\/policies\/([A-Za-z0-9_]+)\/(activate|rollback)$/.exec(path);
    if (pa) return policyAction(req, ctx, pa[1]!, pa[2]!);
    if (path === "/api/v1/routing/preview") return preview(req, ctx);
    if (path === "/api/v1/audit") return auditLog(req, ctx);
    if (path === "/api/v1/credentials") return credentials(req, ctx);
    return null;
  }

  return { route };
}
