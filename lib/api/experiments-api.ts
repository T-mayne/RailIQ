import type { Permission, Principal } from "../auth/session.ts";
import type { Clock } from "../clock.ts";
import { experimentIdFor, type ExperimentDefinition } from "../experiments/definition.ts";
import { armsCsv } from "../experiments/export.ts";
import { LAB_LIMITS, LAB_SCENARIOS, LabRequest, labDefinition } from "../experiments/lab.ts";
import { STRATEGIES } from "../routing/strategies.ts";
import type { ExperimentRow, PaymentStore, Scope } from "../store/types.ts";
import { ApiError, readJson, respond, type Ctx } from "./http.ts";

/**
 * M8b experiments API (spec §18, §21). Lab runs are bounded and run in the server's background
 * job runner; reference runs come from the CLI. The runner itself (simulator + evaluator) lives
 * outside lib/: this module sees only the narrow `ExperimentJobs` port.
 *
 *   GET  /api/v1/experiments/options          limits, scenarios, arm settings (read)
 *   GET  /api/v1/experiments?kind=lab|reference
 *   POST /api/v1/experiments                  start a lab run (run_experiment)
 *   GET  /api/v1/experiments/{id}             definition, status, progress, arms, comparisons
 *   POST /api/v1/experiments/{id}/cancel      (run_experiment)
 *   GET  /api/v1/experiments/{id}/export?format=csv|json   (export)
 */
export interface ExperimentJobs {
  /** Start in the background. Resolves after the 'running' row is written. */
  start(scope: Scope, def: ExperimentDefinition, createdBy: string): Promise<void>;
  /** Experiment id this workspace is running, if any (one job per workspace). */
  running(scope: Scope): string | null;
  /** true when the job was running in this process and has been asked to stop. */
  cancel(experimentId: string): boolean;
  progress(experimentId: string): { done: number; total: number } | null;
}

export interface ExperimentsDeps {
  store: PaymentStore;
  clock: Clock;
  jobs?: ExperimentJobs;
  authorize(req: Request, permission: Permission): Promise<Principal>;
}

const scopeOf = (p: Principal): Scope => ({
  merchant_id: p.merchant_id,
  environment: p.environment,
});
const actorOf = (p: Principal) => p.user_id ?? `api_key:${p.key_id ?? "unknown"}`;
const methodNotAllowed = (m: string) =>
  new ApiError(405, "method_not_allowed", `${m} not allowed here`);

function summary(e: ExperimentRow) {
  const d = e.definition as unknown as ExperimentDefinition;
  return {
    experiment_id: e.experiment_id,
    experiment_key: e.experiment_key,
    kind: e.kind,
    title: e.title,
    status: e.status,
    scenario_id: d.scenario_id,
    size: d.population?.size,
    seeds: d.seeds,
    arms: d.arms?.map((a) => a.arm_id),
    baseline_arm: d.baseline_arm,
    created_by: e.created_by,
    created_at: e.created_at,
    completed_at: e.completed_at,
    error: e.error,
  };
}

export function createExperimentsApi(deps: ExperimentsDeps) {
  const notFound = () => new ApiError(404, "experiment_not_found", "No such experiment");

  async function list(req: Request, ctx: Ctx) {
    const p = await deps.authorize(req, "read");
    const kind = new URL(req.url).searchParams.get("kind");
    if (kind !== null && kind !== "lab" && kind !== "reference")
      throw new ApiError(400, "validation_error", "kind must be lab or reference");
    const rows = (await deps.store.listExperiments(scopeOf(p), 200)).filter(
      (e) => !kind || e.kind === kind,
    );
    return respond(
      200,
      { data: rows.map(summary), running: deps.jobs?.running(scopeOf(p)) ?? null },
      ctx,
    );
  }

  async function start(req: Request, ctx: Ctx) {
    const p = await deps.authorize(req, "run_experiment");
    if (!deps.jobs)
      throw new ApiError(503, "experiments_unavailable", "Experiment jobs are not configured");
    if (p.environment !== "simulation")
      throw new ApiError(403, "forbidden", "Experiments run in the simulation environment only");
    const parsed = LabRequest.safeParse(await readJson(req));
    if (!parsed.success) {
      const problems = parsed.error.issues.map(
        (i) => `${i.path.join(".") || "body"}: ${i.message}`,
      );
      throw new ApiError(
        400,
        "validation_error",
        "Experiment request failed validation",
        false,
        null,
        {
          problems,
        },
      );
    }
    const def = labDefinition(parsed.data);
    const id = experimentIdFor(def);
    const scope = scopeOf(p);
    const existing = await deps.store.getExperiment(scope, id);
    if (existing) {
      if (existing.status === "completed" || existing.status === "running")
        return respond(200, { experiment_id: id, status: existing.status, existing: true }, ctx);
      throw new ApiError(
        409,
        "experiment_exists",
        `An identical experiment already ended as ${existing.status}; it stays on record. Change the title, seeds or size to run it again.`,
      );
    }
    const busy = deps.jobs.running(scope);
    if (busy)
      throw new ApiError(409, "experiment_running", `Experiment ${busy} is still running`, true);
    const since = deps.clock.now().getTime() - 3_600_000;
    const recent = (await deps.store.listExperiments(scope, 200)).filter(
      (e) => e.kind === "lab" && Date.parse(e.created_at) >= since,
    ).length;
    if (recent >= LAB_LIMITS.max_starts_per_hour)
      throw new ApiError(
        429,
        "rate_limited",
        `At most ${LAB_LIMITS.max_starts_per_hour} lab runs per hour per workspace`,
        true,
      );
    try {
      await deps.jobs.start(scope, def, actorOf(p));
    } catch (e) {
      if (e instanceof Error && /still running/.test(e.message))
        throw new ApiError(409, "experiment_running", e.message, true);
      throw e;
    }
    await deps.store.appendAudit({
      ...scope,
      actor: actorOf(p),
      action: "experiment.start",
      entity: id,
      previous: null,
      new: {
        scenario_id: def.scenario_id,
        size: def.population.size,
        seeds: def.seeds,
        arms: def.arms.map((a) => a.arm_id),
      },
      at: deps.clock.now().toISOString(),
    });
    return respond(202, { experiment_id: id, status: "running", existing: false }, ctx);
  }

  async function detail(req: Request, ctx: Ctx, id: string) {
    if (req.method !== "GET") throw methodNotAllowed(req.method);
    const p = await deps.authorize(req, "read");
    const e = await deps.store.getExperiment(scopeOf(p), id);
    if (!e) throw notFound();
    const arms = await deps.store.listExperimentArms(scopeOf(p), id);
    return respond(
      200,
      {
        ...e,
        progress:
          e.status === "running"
            ? (deps.jobs?.progress(id) ?? { done: arms.length, total: null })
            : null,
        arms,
      },
      ctx,
    );
  }

  async function cancel(req: Request, ctx: Ctx, id: string) {
    if (req.method !== "POST") throw methodNotAllowed(req.method);
    const p = await deps.authorize(req, "run_experiment");
    const e = await deps.store.getExperiment(scopeOf(p), id);
    if (!e) throw notFound();
    if (e.status !== "running" || !deps.jobs?.cancel(id))
      throw new ApiError(409, "invalid_state", `Experiment is ${e.status}, not running here`);
    await deps.store.appendAudit({
      ...scopeOf(p),
      actor: actorOf(p),
      action: "experiment.cancel",
      entity: id,
      previous: { status: "running" },
      new: { status: "cancelling" },
      at: deps.clock.now().toISOString(),
    });
    return respond(202, { experiment_id: id, status: "cancelling" }, ctx);
  }

  async function exportOne(req: Request, ctx: Ctx, id: string) {
    if (req.method !== "GET") throw methodNotAllowed(req.method);
    const p = await deps.authorize(req, "export");
    const format = new URL(req.url).searchParams.get("format") ?? "json";
    if (format !== "csv" && format !== "json")
      throw new ApiError(400, "validation_error", "format must be csv or json");
    const e = await deps.store.getExperiment(scopeOf(p), id);
    if (!e) throw notFound();
    const arms = await deps.store.listExperimentArms(scopeOf(p), id);
    if (format === "csv")
      return new Response(armsCsv(id, arms), {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${id}.csv"`,
          "cache-control": "no-store",
          "x-request-id": ctx.request_id,
        },
      });
    return respond(200, { ...e, arms }, ctx, {
      "content-disposition": `attachment; filename="${id}.json"`,
    });
  }

  async function options(req: Request, ctx: Ctx) {
    if (req.method !== "GET") throw methodNotAllowed(req.method);
    await deps.authorize(req, "read");
    return respond(
      200,
      {
        limits: LAB_LIMITS,
        scenarios: Object.entries(LAB_SCENARIOS).map(([id, s]) => ({ scenario_id: id, ...s })),
        strategies: STRATEGIES,
        estimators: ["smoothed", "raw", "none"],
        pricing_books: [
          { id: "v1", label: "Current pricing" },
          { id: "b_increase", label: "PSP B 2.5% → 2.9% from 2026-11-20 (experiment-only)" },
        ],
      },
      ctx,
    );
  }

  /** Returns null when the path is not an experiments route. */
  async function route(req: Request, ctx: Ctx, path: string): Promise<Response | null> {
    if (path === "/api/v1/experiments/options") return options(req, ctx);
    if (path === "/api/v1/experiments") {
      if (req.method === "GET") return list(req, ctx);
      if (req.method === "POST") return start(req, ctx);
      throw methodNotAllowed(req.method);
    }
    const m = /^\/api\/v1\/experiments\/(exp_[a-z0-9_]+)(?:\/(cancel|export))?$/.exec(path);
    if (!m) return null;
    if (m[2] === "cancel") return cancel(req, ctx, m[1]!);
    if (m[2] === "export") return exportOne(req, ctx, m[1]!);
    return detail(req, ctx, m[1]!);
  }

  return { route };
}
