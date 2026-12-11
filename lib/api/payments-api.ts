import { createExperimentsApi, type ExperimentJobs } from "./experiments-api.ts";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Clock } from "../clock.ts";
import type { CapabilityRegistry } from "../eligibility/registry.ts";
import type { EstimatorModel } from "../estimation/hierarchical.ts";
import type { FxSnapshot } from "../money/fx.ts";
import type { PricingBook } from "../pricing/agreements.ts";
import type { LatencyModel } from "../estimation/latency.ts";
import {
  builtinDefaultPolicy,
  policyRestrictions,
  type RoutingPolicyRow,
} from "../policies/policy.ts";
import { retryDecision } from "../payments/retry.ts";
import { evaluateRoutes, type RoutingEvaluation } from "../routing/candidates.ts";
import { selectRoute } from "../routing/strategies.ts";
import type { Outcome } from "../health/breaker.ts";
import { decideEvent, ProviderEventBody } from "../events/apply.ts";
import { SIGNATURE_HEADER, verifySignature } from "../events/signature.ts";
import type { HealthCheck, HealthMonitor } from "../health/monitor.ts";
import { MAX_AMOUNT_MINOR } from "../money/currency.ts";
import { resolveFromStatus } from "../payments/attempt-recorder.ts";
import { type PaymentEvent, type PaymentStatus, transition } from "../payments/state-machine.ts";
import { Currency, type ProviderId } from "../payments/types.ts";
import type {
  AuthorizationResult,
  LifecycleResult,
  NormalizedReason,
  PaymentProcessor,
} from "../processors/contract.ts";
import {
  DuplicateOrderError,
  type AttemptRow,
  type AttemptStatus,
  type CredentialRow,
  type ProviderEventRow,
  type ProviderEventStatus,
  type GuardEventKind,
  type OperationRow,
  type UnresolvedRow,
  type OperationType,
  type PaymentEventRow,
  type PaymentRow,
  type PaymentStore,
  type Scope,
} from "../store/types.ts";
import { hashApiKey, parseBearer } from "./keys.ts";
import {
  ApiError,
  canonicalJson,
  errorBody,
  MAX_BODY_BYTES,
  parseWith,
  readJson,
  respond,
  type Ctx,
} from "./http.ts";
import {
  createOpsApi,
  SIMULATION_SCENARIO_KEY,
  SIMULATOR_SCENARIOS,
  type RoutePreviewInput,
  type SimulationControls,
  type SimulatorScenario,
} from "./ops-api.ts";
import { clientKeyOf, createRateLimiter } from "./rate-limit.ts";
import { createReadApi } from "./read-api.ts";
import {
  can,
  clearedSessionCookie,
  PERMISSIONS,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
  signSession,
  verifySession,
  type Permission,
  type Principal,
} from "../auth/session.ts";

/**
 * Merchant API v1 (M3): create / retrieve / attempts / capture / cancel.
 *
 * Framework-agnostic: takes a WHATWG `Request`, returns a `Response`. Next.js route handlers
 * delegate here, and Vitest calls it directly, so the same code is tested and served.
 *
 * Financial safety rules applied on every mutating call:
 *  1. Authenticate (test keys only) and resolve merchant + environment scope.
 *  2. Claim the Idempotency-Key atomically (key + request hash) BEFORE any side effect.
 *  3. Persist payment/attempt intent, commit, THEN call the provider (no transaction open
 *     across the network call).
 *  4. Apply results through the state machine with compare-and-set.
 *  5. Complete the operation with the exact response so replays return the same body.
 * Routing (M5): the merchant's active policy (pinned on the payment) chooses a strategy over
 * eligible, scored candidates; the decision is persisted before the provider call. At most one
 * retry, only after a CONFIRMED failure with a permitted reason; an unknown outcome is
 * verified on the original provider and never failed over. Operations run under a lease;
 * `recover()` finishes crashed operations and works the unresolved queue with backoff.
 */

export interface ApiDeps {
  store: PaymentStore;
  processors: Partial<Record<ProviderId, PaymentProcessor>>;
  registry: CapabilityRegistry;
  pricing: PricingBook;
  fx: FxSnapshot;
  /** Approval estimator trained on logged observations (an empty model = no-history fallback). */
  model: EstimatorModel;
  /** Latency medians for the lowest_latency objective (optional; documented default). */
  latency?: LatencyModel;
  /** Merchant processor preference (static strategies and tie-breaks). */
  preferenceFor: (merchantId: string) => ProviderId[];
  /** Margin used by the built-in default policy when a merchant has none active. */
  marginBpsFor: (merchantId: string) => number;
  clock: Clock;
  /** Override for deterministic ids in tests. */
  newId?: (prefix: string) => string;
  /** Lease owner id for this process (default: random). */
  instanceId?: string;
  /** Operation lease length (default 30 s). */
  leaseMs?: number;
  /** Unresolved-queue backoff (defaults: 6 checks, 30 s doubling, 15 min cap). */
  unresolved?: Partial<{ maxChecks: number; baseDelayMs: number; maxDelayMs: number }>;
  /** SIMULATION ONLY: the customer completes an authentication challenge with the issuer. */
  customerAuthentication?: (
    processor: ProviderId,
    authenticationId: string,
    succeed?: boolean,
  ) => "succeeded" | "failed";
  /** M6: processor health + circuit breakers. Absent = every processor admitted. */
  health?: HealthMonitor;
  /**
   * Public demo mode (ADR-045): mutations other than simulated payments are refused for every
   * role, and payment creation is rate-limited per client address and per site.
   */
  publicDemo?: boolean;
  /** M6: synthetic per-provider webhook signing secrets. Absent provider = no webhook endpoint. */
  webhookSecrets?: Partial<Record<ProviderId, string>>;
  /** M6: a response slower than this is treated as not received (outcome unknown). Default 8 s. */
  timeoutMs?: number;
  /** M7: data run new payments are tagged with (e.g. the live run, or a populate run). */
  runId?: string;
  /** M7: enables local demo sessions (signed cookies). Absent = API keys only. */
  sessionSecret?: string;
  /** M7: extra origins allowed for cookie-authenticated mutations (the request's own origin always is). */
  allowedOrigins?: string[];
  /** M7b SIMULATION ONLY: condition controls + per-payment scenarios (wired by server/). */
  simulation?: SimulationControls;
  /** M8b: background experiment jobs (server only; absent in tests that do not need them). */
  experiments?: ExperimentJobs;
  /** TEST ONLY: throw SimulatedCrash at a named point to exercise recovery. */
  faults?: (
    point: FaultPoint,
    info: { payment_id: string | null; operation_id: string | null },
  ) => void;
}

const PAN_LIKE = /\d{12,19}/;

const CreatePaymentBody = z
  .object({
    order_id: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_.:-]+$/),
    amount_minor: z.number().int().positive().max(MAX_AMOUNT_MINOR),
    currency: Currency,
    credential_id: z.string().regex(/^cred_[A-Za-z0-9_]+$/),
    capture_method: z.literal("manual").default("manual"),
    metadata: z.record(z.string().max(40), z.string().max(500)).optional(),
  })
  .strict();

const CaptureBody = z.object({ amount_minor: z.number().int().positive().optional() }).strict();
const CancelBody = z.object({}).strict();
/** simulated_result: SIMULATION ONLY: what the customer did at the issuer's challenge. */
const AuthenticationBody = z
  .object({ simulated_result: z.enum(["succeeded", "failed"]).optional() })
  .strict();

// ------------------------------------------------------------------ resources

function paymentResource(p: PaymentRow) {
  return {
    id: p.payment_id,
    object: "payment",
    order_id: p.order_id,
    status: p.status,
    amount_minor: p.amount_minor,
    currency: p.currency,
    amount_captured_minor: p.amount_captured_minor,
    capture_method: p.capture_method,
    credential_id: p.credential_id,
    processor: p.processor_id,
    active_attempt_id: p.active_attempt_id,
    failure_reason: p.failure_reason,
    policy_version: p.policy_version,
    environment: p.environment,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

function attemptResource(a: AttemptRow) {
  return {
    id: a.attempt_id,
    object: "payment_attempt",
    attempt_index: a.attempt_index,
    processor: a.processor_id,
    account_id: a.account_id,
    status: a.status,
    provider_reference: a.provider_reference,
    raw_code: a.raw_code,
    normalized_reason: a.normalized_reason,
    failure_class: a.failure_class,
    latency_ms: a.latency_ms,
    attempt_context: a.attempt_context,
    estimated_fee_minor: a.estimated_fee_minor,
    actual_fee_minor: a.actual_fee_minor,
    fee_currency: a.fee_currency,
    pricing_version: a.pricing_version,
    created_at: a.created_at,
    updated_at: a.updated_at,
  };
}

// ------------------------------------------------------------------ routing evidence

/** Candidates in the strategy's rank order (rank 1 = selected), with all evidence. */
function candidateEvidence(e: RoutingEvaluation, ranking: ProviderId[]) {
  const ordered = [...e.candidates].sort(
    (x, y) => ranking.indexOf(x.processor_id) - ranking.indexOf(y.processor_id),
  );
  return ordered.map((c, i) => ({
    rank: i + 1,
    processor: c.processor_id,
    account_id: c.account_id,
    predicted_approval: Math.round(c.estimate.probability * 1e6) / 1e6,
    interval_90: c.estimate.interval_90.map((x) => Math.round(x * 1e6) / 1e6),
    evidence: {
      successes: c.estimate.successes,
      trials: c.estimate.trials,
      fallback_level: c.estimate.fallback_level,
      window: c.estimate.window,
    },
    estimated_fee_minor: c.fee.success_fee_minor,
    estimated_failed_fee_minor: c.fee.failed_fee_minor,
    fee_currency: c.fee.currency,
    fee_components: c.fee.success_components,
    pricing_version: c.fee.pricing_version,
    expected_contribution_minor: c.expected_contribution_minor,
    expected_contribution_reporting_minor: c.expected_contribution_reporting_minor,
    predicted_latency_ms: c.latency.p50_ms,
    latency_evidence: {
      n: c.latency.n,
      fallback_level: c.latency.fallback_level,
      model: e.versions.latency_model,
    },
  }));
}

// ------------------------------------------------------------------ service

/** Test-only crash points. */
export type FaultPoint = "after_intent" | "after_send" | "after_persist";
export class SimulatedCrash extends Error {
  constructor(readonly point: FaultPoint) {
    super(`simulated crash at ${point}`);
    this.name = "SimulatedCrash";
  }
}
class LeaseLost extends Error {}

export interface PaymentService {
  handle: (req: Request) => Promise<Response>;
  recover: (opts?: { limit?: number }) => Promise<RecoverySummary>;
  /** One scheduler pass: due webhook events, recovery, breaker timers, health windows. */
  tick: () => Promise<{
    events: Record<string, number>;
    recovery: RecoverySummary;
    health_windows: number;
  }>;
  processDueEvents: (limit?: number) => Promise<Record<string, number>>;
  replayEvent: (
    provider: ProviderId,
    eventId: string,
  ) => Promise<{ replayed: boolean; reason?: string; processing_status?: string }>;
}

const WEBHOOK_MAX_ATTEMPTS = 5;

export interface RecoverySummary {
  expired_operations: number;
  recovered: number;
  released: number;
  unresolved_checked: number;
  resolved: number;
  rescheduled: number;
  exhausted: number;
}

interface RetryInfo {
  failed_attempt_id: string;
  failed_processor: ProviderId;
  failure_reason: string | null;
  why: string;
  alert?: string;
}

interface Flow {
  scope: Scope;
  ctx: Ctx | null;
  source: PaymentEventRow["source"];
  operationId: string | null;
  policy: RoutingPolicyRow;
  credential: CredentialRow;
}

export function createPaymentService(deps: ApiDeps): PaymentService {
  const newId = deps.newId ?? ((prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "")}`);
  const clock = deps.clock;
  const now = () => deps.clock.now().toISOString();
  const later = (ms: number) => new Date(deps.clock.now().getTime() + ms).toISOString();
  const owner = deps.instanceId ?? newId("inst");
  const leaseMs = deps.leaseMs ?? 30_000;
  const queueCfg = {
    maxChecks: 6,
    baseDelayMs: 30_000,
    maxDelayMs: 15 * 60_000,
    ...deps.unresolved,
  };
  const fault = (
    point: FaultPoint,
    info: { payment_id: string | null; operation_id: string | null },
  ) => deps.faults?.(point, info);

  /** API key (integration) or local demo session (M7). Server-side, independent of the UI. */
  async function resolvePrincipal(req: Request): Promise<Principal> {
    const header = req.headers.get("authorization");
    if (!header && deps.sessionSecret) {
      const claims = verifySession(
        readCookie(req.headers.get("cookie"), SESSION_COOKIE),
        deps.sessionSecret,
        clock.now().getTime(),
      );
      if (claims) {
        const user = await deps.store.getUser(claims.user_id);
        if (user && !user.disabled_at) {
          return {
            merchant_id: user.merchant_id,
            environment: user.environment,
            kind: "session",
            role: user.role,
            user_id: user.user_id,
            key_id: null,
          };
        }
      }
      throw new ApiError(401, "unauthenticated", "Sign in or provide a valid test API key");
    }
    const parsed = parseBearer(header);
    if (!parsed.ok) {
      if (parsed.reason === "live_key_rejected") {
        throw new ApiError(
          401,
          "live_key_rejected",
          "Live keys are never accepted; use a test key",
        );
      }
      throw new ApiError(401, "unauthenticated", "Provide a valid test API key as a Bearer token");
    }
    const row = await deps.store.findApiKeyByHash(hashApiKey(parsed.key));
    if (!row) throw new ApiError(401, "unauthenticated", "Unknown or revoked API key");
    return {
      merchant_id: row.merchant_id,
      environment: row.environment,
      kind: "api_key",
      role: "integration",
      user_id: null,
      key_id: row.key_id,
    };
  }

  /** Cookie-authenticated mutations must come from our own origin (CSRF). */
  function checkOrigin(req: Request) {
    const origin = req.headers.get("origin");
    const own = new URL(req.url).origin;
    if (!origin || (origin !== own && !(deps.allowedOrigins ?? []).includes(origin))) {
      throw new ApiError(403, "forbidden_origin", "Cross-origin request refused");
    }
  }

  const INTEGRATION_PERMISSIONS: ReadonlySet<Permission> = new Set(["read", "export", "simulate"]);
  const PUBLIC_DEMO_PERMISSIONS: ReadonlySet<Permission> = new Set(["read", "export", "simulate"]);
  const demoLimiter = deps.publicDemo
    ? createRateLimiter({
        perClient: { limit: 20, windowMs: 10 * 60_000 },
        perSite: { limit: 1_000, windowMs: 24 * 60 * 60_000 },
      })
    : null;

  const permits = (p: Principal, permission: Permission) =>
    (p.role === "integration"
      ? INTEGRATION_PERMISSIONS.has(permission)
      : can(p.role, permission)) &&
    (!deps.publicDemo || PUBLIC_DEMO_PERMISSIONS.has(permission));

  async function authorize(req: Request, permission: Permission): Promise<Principal> {
    const p = await resolvePrincipal(req);
    if (!permits(p, permission)) {
      if (deps.publicDemo && !PUBLIC_DEMO_PERMISSIONS.has(permission))
        throw new ApiError(
          403,
          "disabled_in_public_demo",
          `${permission.replace("_", " ")} is disabled in the public demo; run RailIQ locally to try it`,
        );
      throw new ApiError(
        403,
        "forbidden",
        `Your role (${p.role}) cannot ${permission.replace("_", " ")}`,
      );
    }
    if (p.kind === "session" && req.method !== "GET" && req.method !== "HEAD") checkOrigin(req);
    return p;
  }

  async function authenticate(req: Request, permission: Permission = "read"): Promise<Scope> {
    const p = await authorize(req, permission);
    return { merchant_id: p.merchant_id, environment: p.environment };
  }

  function idempotencyKey(req: Request): string {
    const key = req.headers.get("idempotency-key");
    if (!key || !/^[\x21-\x7e]{1,255}$/.test(key)) {
      throw new ApiError(
        400,
        "idempotency_key_required",
        "Idempotency-Key header (1–255 visible ASCII chars) is required",
      );
    }
    return key;
  }

  async function guard(
    scope: Scope,
    kind: GuardEventKind,
    payment_id: string | null,
    operation_type: string | null,
    detail: Record<string, unknown> = {},
  ) {
    await deps.store.recordGuardEvent({
      ...scope,
      event_id: newId("grd"),
      kind,
      payment_id,
      operation_type,
      detail,
      occurred_at: now(),
    });
  }

  /**
   * Run a mutating operation exactly once per (scope, type, Idempotency-Key), under an
   * execution lease. `work` returns the response to store and send; replays return it with
   * HTTP 200. A crash leaves the operation in progress with an expiring lease for recovery.
   */
  async function once(
    scope: Scope,
    type: OperationType,
    key: string,
    hashInput: unknown,
    ctx: Ctx,
    work: (
      operationId: string,
    ) => Promise<{ status: number; body: unknown; payment_id: string | null }>,
  ): Promise<Response> {
    const request_hash = createHash("sha256").update(canonicalJson(hashInput)).digest("hex");
    const operation_id = newId("op");
    const op: OperationRow = {
      ...scope,
      operation_id,
      operation_type: type,
      idempotency_key: key,
      request_hash,
      status: "in_progress",
      payment_id: null,
      response_status: null,
      response_body: null,
      lease_owner: owner,
      lease_expires_at: later(leaseMs),
      created_at: now(),
      completed_at: null,
      run_id: deps.runId ?? null,
    };
    const claim = await deps.store.claimOperation(op);
    if (!claim.claimed) {
      const existing = claim.existing;
      if (existing.request_hash !== request_hash) {
        await guard(scope, "idempotency_conflict", existing.payment_id, type);
        throw new ApiError(
          409,
          "idempotency_conflict",
          "This Idempotency-Key was used with a different request",
          false,
          existing.payment_id,
        );
      }
      if (existing.status === "in_progress") {
        await guard(scope, "idempotency_in_progress", existing.payment_id, type);
        throw new ApiError(
          409,
          "idempotency_in_progress",
          "The original request with this Idempotency-Key is still in progress",
          true,
          existing.payment_id,
        );
      }
      await guard(scope, "idempotent_replay", existing.payment_id, type);
      return respond(200, existing.response_body, ctx, { "idempotent-replayed": "true" });
    }
    let result: { status: number; body: unknown; payment_id: string | null };
    try {
      result = await work(operation_id);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e; // stays in_progress; lease expiry hands it to recover()
      result = { status: e.status, body: errorBody(e, ctx), payment_id: e.payment_id };
    }
    fault("after_persist", { payment_id: result.payment_id, operation_id });
    await deps.store.completeOperation(operation_id, {
      response_status: result.status,
      response_body: result.body,
      payment_id: result.payment_id,
    });
    return respond(result.status, result.body, ctx);
  }

  function event(
    type: PaymentEventRow["type"],
    source: PaymentEventRow["source"],
    ctx: Ctx | null,
    detail: Record<string, unknown> = {},
  ) {
    return {
      event_id: newId("pev"),
      type,
      source,
      correlation_id: ctx?.correlation_id ?? null,
      detail,
      occurred_at: now(),
    };
  }

  async function move(
    scope: Scope,
    p: PaymentRow,
    evt: PaymentEvent,
    source: PaymentEventRow["source"],
    ctx: Ctx | null,
    detail: Record<string, unknown> = {},
    patch: Parameters<PaymentStore["transitionPayment"]>[2]["patch"] = {},
  ): Promise<PaymentRow | null> {
    return deps.store.transitionPayment(scope, p.payment_id, {
      from: p.status,
      to: transition(p.status, evt),
      event: event(evt, source, ctx, detail),
      patch,
    });
  }

  function processorFor(id: ProviderId): PaymentProcessor {
    const proc = deps.processors[id];
    if (!proc) throw new Error(`Processor ${id} not configured`);
    return proc;
  }

  async function loadPayment(scope: Scope, id: string): Promise<PaymentRow> {
    const p = await deps.store.getPayment(scope, id);
    if (!p)
      throw new ApiError(
        404,
        "payment_not_found",
        "No such payment in this merchant and environment",
      );
    return p;
  }

  async function renew(f: Flow) {
    if (f.operationId && !(await deps.store.renewLease(f.operationId, owner, later(leaseMs)))) {
      throw new LeaseLost(`lease lost for ${f.operationId}`);
    }
  }

  // ------------------------------------------------------------- policies
  async function activePolicy(scope: Scope): Promise<RoutingPolicyRow> {
    return (
      (await deps.store.getActivePolicy(scope)) ??
      builtinDefaultPolicy(
        scope,
        deps.preferenceFor(scope.merchant_id),
        deps.marginBpsFor(scope.merchant_id),
        now(),
      )
    );
  }

  async function policyOf(scope: Scope, p: PaymentRow): Promise<RoutingPolicyRow> {
    if (p.policy_version !== "builtin_default") {
      const pinned = await deps.store.getPolicy(scope, p.policy_version);
      if (pinned) return pinned;
    }
    return builtinDefaultPolicy(
      scope,
      deps.preferenceFor(scope.merchant_id),
      deps.marginBpsFor(scope.merchant_id),
      p.created_at,
    );
  }

  // ------------------------------------------------------------- routing + authorization
  function evaluate(f: Flow, p: PaymentRow, exclude: ProviderId[]) {
    const preference = deps.preferenceFor(f.scope.merchant_id);
    // Health is checked for every allowed processor BEFORE scoring.
    const health = new Map<ProviderId, HealthCheck>();
    if (deps.health)
      for (const id of preference)
        health.set(id, deps.health.check(id, f.credential.issuer_country, p.payment_id));
    const restricted = policyRestrictions(f.policy, f.credential, p, deps.fx);
    const allowed = preference.filter(
      (id) =>
        f.policy.allowed_processors.includes(id) &&
        deps.processors[id] !== undefined &&
        !restricted.has(id),
    );
    const evaluation = evaluateRoutes(
      {
        merchant_id: f.scope.merchant_id,
        amount_minor: p.amount_minor,
        currency: p.currency,
        at: p.created_at,
        credential: f.credential,
        allowed,
        margin_bps: f.policy.margin_bps,
        exclude,
      },
      {
        registry: deps.registry,
        pricing: deps.pricing,
        fx: deps.fx,
        model: deps.model,
        latency: deps.latency,
        healthAllows: (id) => health.get(id)?.allowed ?? true,
      },
    );
    evaluation.excluded = evaluation.excluded.map((x) =>
      x.reason === "not_allowed_by_policy" && restricted.has(x.processor_id)
        ? { ...x, reason: restricted.get(x.processor_id)! as never }
        : x,
    );
    const selection = selectRoute(evaluation, f.policy.strategy, {
      preference,
      payment_id: p.payment_id,
    });
    return { evaluation, selection, health };
  }

  function healthEvidence(health: Map<ProviderId, HealthCheck>, chosen: ProviderId | null) {
    if (!deps.health) return null;
    return Object.fromEntries(
      [...health].map(([id, h]) => [
        id,
        {
          allowed: h.allowed,
          states: h.states,
          blocked_by: h.blocked_by,
          probe: id === chosen && h.probes.length > 0,
          ramp_fraction: h.ramp_fraction,
          config: deps.health!.config.version,
        },
      ]),
    );
  }

  async function flushHealth() {
    const events = deps.health?.drainEvents() ?? [];
    if (events.length)
      await deps.store.insertBreakerEvents(
        events.map((e) => ({ ...e, event_id: newId("brk"), run_id: deps.runId ?? null })),
      );
  }

  function classify(r: AuthorizationResult): Outcome {
    if (r.outcome === "authorized" || r.outcome === "requires_action") return "success";
    if (r.outcome === "unknown") return "timeout";
    if (r.outcome === "declined")
      return r.failure_class === "technical"
        ? "technical"
        : r.failure_class === "issuer_decline"
          ? "issuer_decline"
          : "other";
    return "other";
  }

  /** Route and authorize attempt `index` (1, or 2 = the single V1 retry). */
  async function routeAttempt(
    f: Flow,
    p: PaymentRow,
    index: 1 | 2,
    retry: RetryInfo | null,
  ): Promise<PaymentRow> {
    const tried = retry ? [retry.failed_processor] : [];
    const { evaluation, selection, health } = evaluate(f, p, tried);
    const chosenId = selection.selected?.processor_id ?? null;
    const probes = chosenId ? (health.get(chosenId)?.probes ?? []) : [];
    if (probes.length) deps.health!.startProbes(probes); // same tick as the check: no race
    const at = now();
    const decision = {
      decision_id: newId("rdec"),
      payment_id: p.payment_id,
      strategy: selection.strategy,
      policy_version: f.policy.policy_id,
      registry_version: evaluation.versions.registry,
      pricing_book: evaluation.versions.pricing_book,
      model_version: evaluation.versions.model,
      fx_snapshot_id: evaluation.versions.fx_snapshot,
      tie_break_rule: selection.tie_break_rule,
      selection_propensity: selection.selection_propensity,
      candidates: candidateEvidence(evaluation, selection.ranking),
      excluded: evaluation.excluded,
      attempt_context: (index === 1 ? "first_attempt" : "retry") as "first_attempt" | "retry",
      retry,
      health: healthEvidence(health, chosenId),
      created_at: at,
    };

    if (!selection.selected) {
      await deps.store.insertRoutingDecision({
        ...decision,
        attempt_id: null,
        selected_processor: null,
      });
      if (index === 1) {
        const reason =
          evaluation.excluded.length > 0 &&
          evaluation.excluded.every((e) => e.reason === "credential_expired")
            ? "credential_expired"
            : evaluation.excluded.some((e) => e.reason === "health_blocked")
              ? "no_healthy_route"
              : "no_eligible_route";
        return (
          (await move(
            f.scope,
            p,
            "no_eligible_route",
            f.source,
            f.ctx,
            { reason, decision_id: decision.decision_id },
            { failure_reason: reason },
          )) ?? p
        );
      }
      // Retry allowed but no alternative route: the original confirmed failure stands.
      return (
        (await move(
          f.scope,
          p,
          "auth_declined",
          f.source,
          f.ctx,
          { retry: "no_alternative_route", decision_id: decision.decision_id },
          {
            failure_reason: retry?.failure_reason ?? "declined",
          },
        )) ?? p
      );
    }
    const chosen = selection.selected;
    const attempt: AttemptRow = {
      attempt_id: newId("att"),
      payment_id: p.payment_id,
      attempt_index: index,
      processor_id: chosen.processor_id,
      account_id: chosen.account_id,
      provider_operation_key: `${p.payment_id}:auth:${index}`,
      provider_reference: null,
      status: "intent_recorded",
      raw_code: null,
      normalized_reason: null,
      failure_class: null,
      latency_ms: null,
      estimated_fee_minor: chosen.fee.success_fee_minor,
      fee_currency: chosen.fee.currency,
      fee_breakdown: {
        success: chosen.fee.success_components,
        failed: chosen.fee.failed_components,
        failed_fee_minor: chosen.fee.failed_fee_minor,
      },
      pricing_version: chosen.fee.pricing_version,
      actual_fee_minor: null,
      attempt_context: decision.attempt_context,
      authentication_id: null,
      created_at: at,
      updated_at: at,
    };
    // Persist intent (attempt + decision + route) BEFORE the provider call.
    await deps.store.insertAttempt(attempt);
    await deps.store.insertRoutingDecision({
      ...decision,
      attempt_id: attempt.attempt_id,
      selected_processor: chosen.processor_id,
    });
    const authorizing = await move(
      f.scope,
      p,
      index === 1 ? "route_selected" : "retry_route_selected",
      f.source,
      f.ctx,
      {
        processor: chosen.processor_id,
        decision_id: decision.decision_id,
        strategy: selection.strategy,
        policy_version: f.policy.policy_id,
        ...(retry ? { retry } : {}),
      },
      { processor_id: chosen.processor_id, active_attempt_id: attempt.attempt_id },
    );
    if (!authorizing) throw new Error("payment changed concurrently during routing");
    fault("after_intent", { payment_id: p.payment_id, operation_id: f.operationId });
    return sendAndApply(f, authorizing, attempt, undefined, probes);
  }

  async function sendAuthorization(
    p: PaymentRow,
    attempt: AttemptRow,
    credential: CredentialRow,
    resume?: { authentication_id: string },
  ): Promise<AuthorizationResult> {
    let result: AuthorizationResult;
    try {
      result = await processorFor(attempt.processor_id).authorize({
        provider_operation_key: resume
          ? `${attempt.provider_operation_key}:resume`
          : attempt.provider_operation_key,
        merchant_reference: p.payment_id,
        attempt_id: attempt.attempt_id,
        amount_minor: p.amount_minor,
        currency: p.currency,
        credential: {
          credential_id: credential.credential_id,
          token_type: credential.token_type,
          token_provider: credential.token_provider,
          card_network: credential.card_network,
          issuer_country: credential.issuer_country,
          funding_type: credential.funding_type,
        },
        capture_method: "manual",
        ...(resume ? { authentication: resume } : {}),
      });
    } catch {
      // We cannot know whether the provider executed: unknown, never failure.
      return {
        outcome: "unknown",
        provider_reference: null,
        error: "connection_reset",
        normalized_reason: "unknown_outcome",
        latency_ms: 0,
      };
    }
    // M6 timeout: a response slower than timeout_ms is one RailIQ stopped waiting for. The
    // provider may still have executed it, so it is unknown and verified like any other.
    const timeoutMs = deps.timeoutMs ?? 8_000;
    if (result.outcome !== "unknown" && result.latency_ms > timeoutMs) {
      return {
        outcome: "unknown",
        provider_reference: null, // the response (and its reference) was never received
        error: "timeout",
        normalized_reason: "unknown_outcome",
        latency_ms: result.latency_ms,
      };
    }
    return result;
  }

  async function sendAndApply(
    f: Flow,
    p: PaymentRow,
    attempt: AttemptRow,
    resume?: { authentication_id: string },
    probes: string[] = [],
  ): Promise<PaymentRow> {
    await renew(f);
    const result = await sendAuthorization(p, attempt, f.credential, resume);
    deps.health?.record(
      attempt.processor_id,
      f.credential.issuer_country,
      classify(result),
      result.latency_ms,
      probes,
    );
    await flushHealth();
    fault("after_send", { payment_id: p.payment_id, operation_id: f.operationId });
    return applyResult(f, p, attempt, result);
  }

  async function applyResult(
    f: Flow,
    p: PaymentRow,
    attempt: AttemptRow,
    result: AuthorizationResult,
  ): Promise<PaymentRow> {
    const { attemptStatus, evt, failure_reason } = interpretAuthorization(result);
    const normalized = "normalized_reason" in result ? result.normalized_reason : null;
    await deps.store.updateAttempt(
      attempt.attempt_id,
      {
        status: attemptStatus,
        provider_reference: result.provider_reference ?? attempt.provider_reference,
        raw_code: "raw_code" in result ? result.raw_code : null,
        normalized_reason: normalized,
        failure_class: result.outcome === "declined" ? result.failure_class : null,
        latency_ms: result.latency_ms,
        ...(result.outcome === "requires_action"
          ? { authentication_id: result.next_action.authentication_id }
          : {}),
      },
      now(),
    );
    if (attemptStatus === "confirmed_failure" || attemptStatus === "rejected_not_executed") {
      const rd = retryDecision({
        attempt_status: attemptStatus,
        normalized_reason: normalized,
        attempts_made: attempt.attempt_index,
        retry_budget: f.policy.retry_budget,
      });
      if (rd.allowed && attempt.attempt_index === 1) {
        return routeAttempt(f, p, 2, {
          failed_attempt_id: attempt.attempt_id,
          failed_processor: attempt.processor_id,
          failure_reason,
          why: rd.why,
          ...(rd.alert ? { alert: rd.alert } : {}),
        });
      }
    }
    if (attemptStatus === "unknown" && f.policy.retry_budget > attempt.attempt_index - 1) {
      // The retry rules would otherwise consider another route: record that we did NOT.
      await guard(f.scope, "failover_blocked_unknown", p.payment_id, "payment.authorize", {
        attempt_id: attempt.attempt_id,
        processor: attempt.processor_id,
      });
    }
    const final = await move(
      f.scope,
      p,
      evt,
      "provider_result",
      f.ctx,
      { outcome: result.outcome, attempt_id: attempt.attempt_id },
      failure_reason ? { failure_reason } : {},
    );
    if (!final) throw new Error("payment changed concurrently during authorization");
    if (final.status === "unknown")
      await enqueue(
        f.scope,
        final.payment_id,
        "verify_authorization",
        "authorization_outcome_unknown",
      );
    return final;
  }

  async function enqueue(
    scope: Scope,
    payment_id: string,
    kind: UnresolvedRow["kind"],
    reason: string,
  ) {
    const at = now();
    await deps.store.enqueueUnresolved({
      ...scope,
      item_id: newId("unr"),
      payment_id,
      kind,
      reason,
      status: "open",
      checks: 0,
      max_checks: queueCfg.maxChecks,
      next_check_at: later(queueCfg.baseDelayMs),
      resolution: null,
      created_at: at,
      updated_at: at,
    });
  }

  async function createResult(
    scope: Scope,
    p: PaymentRow,
  ): Promise<{ status: number; body: unknown; payment_id: string }> {
    if (
      p.status === "failed" &&
      p.active_attempt_id === null &&
      p.failure_reason === "no_healthy_route"
    ) {
      const decisions = await deps.store.listRoutingDecisions(scope, p.payment_id);
      throw new ApiError(
        503,
        "no_healthy_route",
        "Every eligible processor is currently unavailable (circuit open); no authorization was attempted. Retry later with a new Idempotency-Key; the order_id can be reused.",
        true,
        p.payment_id,
        { payment: paymentResource(p), excluded: decisions.at(-1)?.excluded ?? [] },
      );
    }
    if (p.status === "failed" && p.active_attempt_id === null) {
      const decisions = await deps.store.listRoutingDecisions(scope, p.payment_id);
      throw new ApiError(
        422,
        "no_eligible_route",
        `No eligible route (${p.failure_reason}); no authorization was attempted`,
        false,
        p.payment_id,
        {
          payment: paymentResource(p),
          excluded: decisions.at(-1)?.excluded ?? [],
        },
      );
    }
    const resource: Record<string, unknown> = paymentResource(p);
    if (p.status === "requires_action") {
      const a = (await deps.store.listAttempts(scope, p.payment_id)).find(
        (x) => x.attempt_id === p.active_attempt_id,
      );
      if (a?.authentication_id)
        resource.next_action = { type: "authenticate", authentication_id: a.authentication_id };
    }
    return {
      status: p.status === "unknown" || p.status === "authorizing" ? 202 : 201,
      body: resource,
      payment_id: p.payment_id,
    };
  }

  // ---------------------------------------------------------------- POST /payments
  async function createPayment(req: Request, ctx: Ctx): Promise<Response> {
    const scope = await authenticate(req, "simulate");
    const key = idempotencyKey(req);
    const body = parseWith(CreatePaymentBody, await readJson(req));
    if (demoLimiter) {
      const refused = demoLimiter.take(clientKeyOf(req), clock.now().getTime());
      if (refused)
        throw new ApiError(
          429,
          "rate_limited",
          refused.scope === "client"
            ? "The public demo allows 20 simulated payments per visitor every 10 minutes"
            : "The public demo has reached its daily limit of simulated payments; try again tomorrow",
          true,
          null,
          { retry_after_s: refused.retryAfterS },
        );
    }
    const scenarioRaw = body.metadata?.[SIMULATION_SCENARIO_KEY];
    const scenario =
      scenarioRaw === undefined
        ? null
        : (SIMULATOR_SCENARIOS as readonly string[]).includes(scenarioRaw)
          ? (scenarioRaw as SimulatorScenario)
          : null;
    if (scenarioRaw !== undefined && !scenario)
      throw new ApiError(
        400,
        "validation_error",
        `metadata.${SIMULATION_SCENARIO_KEY} must be one of ${SIMULATOR_SCENARIOS.join(", ")}`,
      );
    if (scenario && (!deps.simulation || scope.environment !== "simulation"))
      throw new ApiError(
        400,
        "validation_error",
        `metadata.${SIMULATION_SCENARIO_KEY} is only available in the simulation environment`,
      );
    if (body.metadata && Object.values(body.metadata).some((v) => PAN_LIKE.test(v))) {
      throw new ApiError(
        422,
        "sensitive_data_rejected",
        "Metadata must not contain card-number-like values",
      );
    }
    return once(
      scope,
      "payment.create",
      key,
      { path: "POST /payments", body },
      ctx,
      async (operationId) => {
        const credential = await deps.store.getCredential(scope, body.credential_id);
        if (!credential)
          throw new ApiError(422, "credential_not_found", "Unknown credential for this merchant");
        // The policy is resolved ONCE and pinned on the payment (retries and recovery reuse it).
        const policy = await activePolicy(scope);
        const payment_id = newId("pay");
        const created = now();
        const base: PaymentRow = {
          ...scope,
          payment_id,
          order_id: body.order_id,
          credential_id: body.credential_id,
          amount_minor: body.amount_minor,
          currency: body.currency,
          capture_method: body.capture_method,
          status: "routing",
          processor_id: null,
          active_attempt_id: null,
          failure_reason: null,
          amount_captured_minor: 0,
          policy_version: policy.policy_id,
          run_id: deps.runId ?? null,
          created_at: created,
          updated_at: created,
        };
        try {
          await deps.store.insertPayment(
            base,
            {
              ...event("created", "api", ctx, {
                order_id: body.order_id,
                strategy: policy.strategy,
                ...(scenario ? { simulation_scenario: scenario } : {}),
              }),
              payment_id,
              previous_status: null,
              new_status: "routing",
            },
            operationId,
          );
        } catch (e) {
          if (e instanceof DuplicateOrderError) {
            await guard(scope, "duplicate_order", null, "payment.create", {
              order_id: body.order_id,
            });
            throw new ApiError(409, "duplicate_order", "This order_id already has a payment");
          }
          throw e;
        }
        // Simulator scenario: bound to THIS payment id before its first authorization, so no
        // other traffic can consume it. Recorded on the created event (visible in the trace).
        if (scenario) deps.simulation!.bindScenario(payment_id, scenario);
        const final = await routeAttempt(
          { scope, ctx, source: "api", operationId, policy, credential },
          base,
          1,
          null,
        );
        return createResult(scope, final);
      },
    );
  }

  // ---------------------------------------------------------------- verification
  /** Resolve in-flight states from authoritative provider status (lazy verification). */
  async function verify(
    scope: Scope,
    p: PaymentRow,
    source: PaymentEventRow["source"] = "status_verification",
  ): Promise<PaymentRow> {
    if (!p.processor_id || !p.active_attempt_id) return p;
    if (!["unknown", "capture_pending", "cancel_pending"].includes(p.status)) return p;
    const attempt = (await deps.store.listAttempts(scope, p.payment_id)).find(
      (a) => a.attempt_id === p.active_attempt_id,
    );
    if (!attempt) return p;
    let status;
    try {
      status = await processorFor(p.processor_id).getPaymentStatus(attempt.provider_operation_key);
    } catch {
      return p;
    }
    if (status.lookup !== "ok" || !status.found || !status.definitive) return p;
    const detail = { provider_status: status.status, attempt_id: attempt.attempt_id };

    if (p.status === "unknown") {
      const resolved = resolveFromStatus(status) as AttemptStatus | null;
      if (!resolved) return p;
      return resolveUnknown(scope, p, attempt, resolved, {
        provider_status: status.status,
        provider_reference: status.provider_reference,
        raw_code: status.raw_code,
        source,
        how: "status_lookup",
      });
    }
    if (p.status === "capture_pending" && status.status === "captured") {
      await deps.store.resolveUnresolvedFor(scope, p.payment_id, "provider_status_captured", now());
      return (
        (await move(scope, p, "capture_succeeded", source, null, detail, {
          amount_captured_minor: status.amount_captured_minor,
        })) ?? p
      );
    }
    if (p.status === "cancel_pending" && status.status === "voided") {
      await deps.store.resolveUnresolvedFor(scope, p.payment_id, "provider_status_voided", now());
      return (await move(scope, p, "cancel_succeeded", source, null, detail)) ?? p;
    }
    return p;
  }

  /**
   * Apply authoritative evidence (status lookup or webhook) to an UNKNOWN authorization. A
   * confirmed technical failure may then take the single retry; nothing else is re-decided.
   */
  async function resolveUnknown(
    scope: Scope,
    p: PaymentRow,
    attempt: AttemptRow,
    resolved: AttemptStatus,
    ev: {
      provider_status: string;
      provider_reference: string | null;
      raw_code: string | null;
      source: PaymentEventRow["source"];
      how: "status_lookup" | "webhook";
    },
  ): Promise<PaymentRow> {
    const technical = ev.provider_status === "failed";
    const normalized: NormalizedReason | null =
      resolved === "authorized"
        ? "approved"
        : resolved === "confirmed_failure" && technical
          ? "confirmed_technical_failure"
          : null;
    await deps.store.updateAttempt(
      attempt.attempt_id,
      {
        status: resolved,
        provider_reference: ev.provider_reference ?? attempt.provider_reference,
        raw_code: ev.raw_code,
        normalized_reason: normalized,
      },
      now(),
    );
    await deps.store.resolveUnresolvedFor(
      scope,
      p.payment_id,
      `${ev.how === "webhook" ? "webhook" : "provider_status"}_${ev.provider_status}`,
      now(),
    );
    const confirmedBy =
      ev.how === "webhook" ? "confirmed_by_webhook" : "confirmed_by_status_lookup";
    if (resolved === "confirmed_failure") {
      const policy = await policyOf(scope, p);
      const rd = retryDecision({
        attempt_status: "confirmed_failure",
        normalized_reason: normalized,
        attempts_made: attempt.attempt_index,
        retry_budget: policy.retry_budget,
      });
      if (rd.allowed && attempt.attempt_index === 1) {
        const credential = await deps.store.getCredential(scope, p.credential_id);
        if (credential) {
          // The original provider CONFIRMED no authorization; only now may another route be tried.
          return routeAttempt(
            { scope, ctx: null, source: ev.source, operationId: null, policy, credential },
            p,
            2,
            {
              failed_attempt_id: attempt.attempt_id,
              failed_processor: attempt.processor_id,
              failure_reason: confirmedBy,
              why: rd.why,
            },
          );
        }
      }
    }
    const evt: PaymentEvent =
      resolved === "authorized"
        ? "auth_authorized"
        : resolved === "requires_action"
          ? "auth_requires_action"
          : "auth_declined";
    return (
      (await move(
        scope,
        p,
        evt,
        ev.source,
        null,
        { provider_status: ev.provider_status, attempt_id: attempt.attempt_id, via: ev.how },
        evt === "auth_declined" ? { failure_reason: confirmedBy } : {},
      )) ?? p
    );
  }

  // ---------------------------------------------------------------- provider webhooks (M6)
  async function receiveWebhook(req: Request, ctx: Ctx, provider: string): Promise<Response> {
    const at = now();
    const reject = async (status: number, reason: string, message: string) => {
      await deps.store.recordWebhookRejection({
        rejection_id: newId("whr"),
        provider_id: provider.slice(0, 40),
        reason,
        received_at: at,
      });
      throw new ApiError(
        status,
        reason === "unknown_provider" ? "route_not_found" : "webhook_rejected",
        message,
      );
    };
    const secret = deps.webhookSecrets?.[provider as ProviderId];
    if (!secret) return reject(404, "unknown_provider", "No webhook endpoint for this provider");
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES)
      return reject(413, "payload_too_large", "Webhook body too large");
    const sig = verifySignature(
      raw,
      req.headers.get(SIGNATURE_HEADER) ?? undefined,
      secret,
      deps.clock.now().getTime(),
    );
    if (!sig.valid) return reject(401, sig.reason, `Signature verification failed (${sig.reason})`);
    let parsed;
    try {
      parsed = ProviderEventBody.safeParse(JSON.parse(raw));
    } catch {
      return reject(400, "malformed_payload", "Webhook body is not JSON");
    }
    if (!parsed.success) return reject(400, "malformed_payload", "Webhook body failed validation");
    const body = parsed.data;
    if (body.provider_id !== provider) {
      return reject(401, "provider_mismatch", "Event provider does not match this endpoint");
    }
    // Durable receipt BEFORE acknowledgement; duplicates are counted, never reapplied.
    const { inserted, row } = await deps.store.insertProviderEvent({
      provider_id: body.provider_id,
      event_id: body.event_id,
      event_type: body.type,
      provider_reference: body.provider_reference,
      provider_operation_key: body.provider_operation_key,
      sequence: body.sequence,
      payload: body as Record<string, unknown>,
      received_at: at,
      signature_timestamp: new Date(sig.timestamp_ms).toISOString(),
      delivery_count: 1,
      merchant_id: null,
      environment: null,
      payment_id: null,
      attempt_id: null,
      processing_status: "received",
      processing_attempts: 0,
      next_attempt_at: null,
      last_error: null,
      detail: {},
      processed_at: null,
    });
    if (!inserted) {
      return respond(
        200,
        { received: true, duplicate: true, processing_status: row.processing_status },
        ctx,
      );
    }
    const status = await processProviderEvent(row);
    return respond(200, { received: true, duplicate: false, processing_status: status }, ctx);
  }

  /** Process one received event; failures are retried with backoff, then dead-lettered. */
  async function processProviderEvent(row: ProviderEventRow): Promise<ProviderEventStatus> {
    const at = now();
    try {
      const outcome = await applyProviderEvent(row);
      await deps.store.updateProviderEvent(row.provider_id, row.event_id, {
        ...outcome.link,
        processing_status: outcome.status,
        processing_attempts: row.processing_attempts + 1,
        next_attempt_at: null,
        last_error: null,
        detail: outcome.detail,
        processed_at: at,
      });
      return outcome.status;
    } catch (e) {
      const attempts = row.processing_attempts + 1;
      const dead = attempts >= WEBHOOK_MAX_ATTEMPTS;
      await deps.store.updateProviderEvent(row.provider_id, row.event_id, {
        processing_status: dead ? "dead_lettered" : "failed",
        processing_attempts: attempts,
        next_attempt_at: dead ? null : later(5_000 * 2 ** (attempts - 1)),
        last_error: (e instanceof Error ? e.message : "processing error").slice(0, 300),
      });
      return dead ? "dead_lettered" : "failed";
    }
  }

  async function applyProviderEvent(row: ProviderEventRow): Promise<{
    status: ProviderEventStatus;
    detail: Record<string, unknown>;
    link: { merchant_id: string; environment: string; payment_id: string; attempt_id: string };
  }> {
    const baseKey = row.provider_operation_key.replace(/:resume$/, "");
    const match = await deps.store.findAttemptByProviderKey(baseKey);
    if (!match) throw new Error(`no attempt for provider operation key (${row.provider_id})`);
    const { attempt, scope } = match;
    if (attempt.processor_id !== row.provider_id)
      throw new Error("event provider does not own this attempt");
    const p = await loadPayment(scope, attempt.payment_id);
    const link = { ...scope, payment_id: p.payment_id, attempt_id: attempt.attempt_id };
    const payload = row.payload as unknown as ProviderEventBody;
    const decision = decideEvent({
      type: row.event_type,
      provider_status: payload.status,
      sequence: row.sequence,
      last_processed_sequence: await deps.store.maxProcessedSequence(
        row.provider_id,
        row.provider_reference,
      ),
      payment_status: p.status,
      is_active_attempt: p.active_attempt_id === attempt.attempt_id,
      attempt_status: attempt.status,
    });
    const detail: Record<string, unknown> = {
      decision: decision.action,
      payment_status_before: p.status,
    };
    const evDetail = {
      provider_event_id: row.event_id,
      attempt_id: attempt.attempt_id,
      via: "webhook",
    };
    switch (decision.action) {
      case "defer":
        throw new Error(`deferred: ${decision.why}`);
      case "ignore_stale":
        return { status: "ignored_stale", detail: { ...detail, why: decision.why }, link };
      case "ignore_unsupported":
        return { status: "ignored_unsupported", detail: { ...detail, why: decision.why }, link };
      case "ignore_already_applied":
        return {
          status: "ignored_already_applied",
          detail: { ...detail, why: decision.why },
          link,
        };
      case "conflict": {
        // Contradicting evidence: ask the provider, record both, change nothing automatically.
        let lookup: unknown = "unavailable";
        try {
          const st = await processorFor(attempt.processor_id).getPaymentStatus(
            attempt.provider_operation_key,
          );
          lookup =
            st.lookup === "ok" && st.found ? { status: st.status, definitive: st.definitive } : st;
        } catch {
          /* lookup failure is itself recorded */
        }
        return {
          status: "conflict",
          detail: { ...detail, why: decision.why, status_lookup: lookup },
          link,
        };
      }
      case "update_attempt_only":
        await deps.store.updateAttempt(
          attempt.attempt_id,
          {
            status: decision.resolved,
            raw_code: payload.raw_code,
            provider_reference: row.provider_reference,
          },
          now(),
        );
        return {
          status: "applied",
          detail: { ...detail, applied: `attempt:${decision.resolved}` },
          link,
        };
      case "resolve_unknown": {
        const after = await resolveUnknown(scope, p, attempt, decision.resolved, {
          provider_status: payload.status,
          provider_reference: row.provider_reference,
          raw_code: payload.raw_code,
          source: "provider_webhook",
          how: "webhook",
        });
        return {
          status: "applied",
          detail: { ...detail, applied: `${p.status}->${after.status}` },
          link,
        };
      }
      case "capture_succeeded": {
        const after = await move(
          scope,
          p,
          "capture_succeeded",
          "provider_webhook",
          null,
          evDetail,
          {
            amount_captured_minor: payload.amount_captured_minor,
          },
        );
        if (!after) throw new Error("payment changed concurrently");
        await deps.store.resolveUnresolvedFor(scope, p.payment_id, "webhook_captured", now());
        return {
          status: "applied",
          detail: { ...detail, applied: "capture_pending->captured" },
          link,
        };
      }
      case "cancel_succeeded": {
        const after = await move(scope, p, "cancel_succeeded", "provider_webhook", null, evDetail);
        if (!after) throw new Error("payment changed concurrently");
        await deps.store.resolveUnresolvedFor(scope, p.payment_id, "webhook_voided", now());
        return {
          status: "applied",
          detail: { ...detail, applied: "cancel_pending->cancelled" },
          link,
        };
      }
    }
  }

  async function processDueEvents(limit = 200): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const row of await deps.store.listDueProviderEvents(now(), limit)) {
      const st = await processProviderEvent(row);
      out[st] = (out[st] ?? 0) + 1;
    }
    return out;
  }

  /**
   * Re-run processing of a stored event (developer tooling). Only failed, dead-lettered or
   * conflict events are re-run; applied/ignored events are returned unchanged (idempotent).
   */
  async function replayEvent(provider: ProviderId, eventId: string) {
    const row = await deps.store.getProviderEvent(provider, eventId);
    if (!row) return { replayed: false, reason: "not_found" as const };
    if (!["failed", "dead_lettered", "conflict"].includes(row.processing_status)) {
      return {
        replayed: false,
        reason: "already_final" as const,
        processing_status: row.processing_status,
      };
    }
    await deps.store.updateProviderEvent(provider, eventId, {
      processing_status: "received",
      next_attempt_at: null,
      processing_attempts: 0,
    });
    const status = await processProviderEvent({
      ...row,
      processing_status: "received",
      processing_attempts: 0,
    });
    return { replayed: true, processing_status: status };
  }

  /** One scheduler pass (M6): events, recovery, breaker timers, health aggregates. */
  async function tick() {
    const events = await processDueEvents();
    const recovery = await recover();
    deps.health?.tick();
    await flushHealth();
    const minutes = deps.health?.drainMinutes() ?? [];
    if (minutes.length) await deps.store.insertHealthWindows(minutes);
    return { events, recovery, health_windows: minutes.length };
  }

  async function getPayment(req: Request, ctx: Ctx, id: string): Promise<Response> {
    const scope = await authenticate(req);
    const p = await verify(scope, await loadPayment(scope, id));
    return respond(200, paymentResource(p), ctx);
  }

  async function listAttempts(req: Request, ctx: Ctx, id: string): Promise<Response> {
    const scope = await authenticate(req);
    await loadPayment(scope, id);
    const attempts = await deps.store.listAttempts(scope, id);
    const decisions = await deps.store.listRoutingDecisions(scope, id);
    return respond(
      200,
      {
        object: "list",
        payment_id: id,
        data: attempts.map(attemptResource),
        routing_decisions: decisions.map((d) => ({
          id: d.decision_id,
          attempt_id: d.attempt_id,
          attempt_context: d.attempt_context,
          strategy: d.strategy,
          selected_processor: d.selected_processor,
          tie_break_rule: d.tie_break_rule,
          selection_propensity: d.selection_propensity,
          retry: d.retry,
          health: d.health,
          versions: {
            policy: d.policy_version,
            capabilities: d.registry_version,
            pricing: d.pricing_book,
            model: d.model_version,
            fx_snapshot: d.fx_snapshot_id,
          },
          candidates: d.candidates,
          excluded: d.excluded,
          created_at: d.created_at,
        })),
      },
      ctx,
    );
  }

  // ---------------------------------------------------------------- POST /payments/{id}/authentication
  async function authenticatePayment(req: Request, ctx: Ctx, id: string): Promise<Response> {
    const scope = await authenticate(req, "simulate");
    const key = idempotencyKey(req);
    const body = parseWith(AuthenticationBody, await readJson(req));
    return once(
      scope,
      "payment.authenticate",
      key,
      { path: `POST /payments/${id}/authentication`, body },
      ctx,
      async (operationId) => {
        const p = await loadPayment(scope, id);
        if (p.status !== "requires_action") {
          throw new ApiError(
            409,
            "invalid_state",
            `Cannot authenticate a payment in status ${p.status}`,
            false,
            id,
          );
        }
        const attempt = (await deps.store.listAttempts(scope, id)).find(
          (a) => a.attempt_id === p.active_attempt_id,
        );
        if (!attempt?.authentication_id || !p.processor_id)
          throw new ApiError(
            409,
            "invalid_state",
            "No pending authentication for this payment",
            false,
            id,
          );
        if (!deps.customerAuthentication) {
          throw new ApiError(
            501,
            "authentication_unavailable",
            "Customer authentication is only simulated in this environment",
            false,
            id,
          );
        }
        // Simulation-only: the customer completes the challenge with the issuer, outside RailIQ.
        const outcome = deps.customerAuthentication(
          p.processor_id,
          attempt.authentication_id,
          body.simulated_result === undefined ? undefined : body.simulated_result === "succeeded",
        );
        const credential = await deps.store.getCredential(scope, p.credential_id);
        if (!credential) throw new Error("credential disappeared");
        const resuming = await move(scope, p, "authentication_completed", "api", ctx, {
          attempt_id: attempt.attempt_id,
          customer_outcome: outcome,
        });
        if (!resuming) {
          await guard(scope, "stale_transition_rejected", id, "payment.authenticate");
          throw new ApiError(409, "invalid_state", "Payment changed concurrently", true, id);
        }
        const policy = await policyOf(scope, p);
        // Resume on the SAME provider and attempt; no failover after authentication.
        const final = await sendAndApply(
          {
            scope,
            ctx,
            source: "api",
            operationId,
            policy: { ...policy, retry_budget: 0 },
            credential,
          },
          resuming,
          attempt,
          {
            authentication_id: attempt.authentication_id,
          },
        );
        return {
          status: final.status === "unknown" ? 202 : 200,
          body: {
            ...paymentResource(final),
            operation: { type: "authentication", customer_outcome: outcome },
          },
          payment_id: id,
        };
      },
    );
  }

  // ---------------------------------------------------------------- lifecycle
  async function lifecycleOutcome(call: () => Promise<LifecycleResult>): Promise<LifecycleResult> {
    try {
      return await call();
    } catch {
      return { outcome: "unknown", provider_reference: null, error: "timeout", latency_ms: 0 };
    }
  }

  async function capturePayment(req: Request, ctx: Ctx, id: string): Promise<Response> {
    const scope = await authenticate(req, "simulate");
    const key = idempotencyKey(req);
    const body = parseWith(CaptureBody, await readJson(req));
    return once(
      scope,
      "payment.capture",
      key,
      { path: `POST /payments/${id}/capture`, body },
      ctx,
      async (operationId) => {
        const p = await loadPayment(scope, id);
        if (body.amount_minor !== undefined && body.amount_minor !== p.amount_minor) {
          throw new ApiError(
            422,
            "partial_capture_not_supported",
            "Only full capture is supported (partial capture is V2)",
            false,
            id,
          );
        }
        if (p.status !== "authorized") {
          throw new ApiError(
            409,
            "invalid_state",
            `Cannot capture a payment in status ${p.status}`,
            false,
            id,
          );
        }
        const pending = await move(scope, p, "capture_started", "api", ctx, {
          operation_id: operationId,
        });
        if (!pending) {
          await guard(scope, "stale_transition_rejected", id, "payment.capture");
          throw new ApiError(409, "invalid_state", "Payment changed concurrently", true, id);
        }
        const attempt = (await deps.store.listAttempts(scope, id)).find(
          (a) => a.attempt_id === p.active_attempt_id,
        );
        if (!attempt?.provider_reference)
          throw new Error("authorized payment without provider reference");

        const capture_id = newId("cap");
        const provider_operation_key = `${id}:capture:${operationId}`;
        await deps.store.insertCapture({
          capture_id,
          payment_id: id,
          attempt_id: attempt.attempt_id,
          provider_operation_key,
          amount_minor: p.amount_minor,
          currency: p.currency,
          status: "intent_recorded",
          raw_code: null,
          created_at: now(),
          updated_at: now(),
        });
        const r = await lifecycleOutcome(() =>
          processorFor(attempt.processor_id).capture({
            provider_operation_key,
            provider_reference: attempt.provider_reference!,
            amount_minor: p.amount_minor,
          }),
        );
        await deps.store.updateCapture(
          capture_id,
          {
            status:
              r.outcome === "succeeded"
                ? "succeeded"
                : r.outcome === "failed"
                  ? "failed"
                  : "unknown",
            raw_code: "raw_code" in r ? r.raw_code : null,
          },
          now(),
        );
        const detail = { operation_id: operationId, capture_id, outcome: r.outcome };
        const final =
          r.outcome === "succeeded"
            ? await move(scope, pending, "capture_succeeded", "provider_result", ctx, detail, {
                amount_captured_minor: p.amount_minor,
              })
            : r.outcome === "failed"
              ? await move(scope, pending, "capture_failed", "provider_result", ctx, {
                  ...detail,
                  raw_code: r.raw_code,
                })
              : pending; // unknown: stay capture_pending until verified
        if (!final) throw new Error("payment changed concurrently during capture");
        if (r.outcome === "unknown")
          await enqueue(scope, id, "verify_capture", "capture_outcome_unknown");
        return {
          status: r.outcome === "unknown" ? 202 : 200,
          body: {
            ...paymentResource(final),
            operation: {
              type: "capture",
              outcome: r.outcome,
              ...("raw_code" in r ? { raw_code: r.raw_code } : {}),
            },
          },
          payment_id: id,
        };
      },
    );
  }

  async function cancelPayment(req: Request, ctx: Ctx, id: string): Promise<Response> {
    const scope = await authenticate(req, "simulate");
    const key = idempotencyKey(req);
    const body = parseWith(CancelBody, await readJson(req));
    return once(
      scope,
      "payment.cancel",
      key,
      { path: `POST /payments/${id}/cancel`, body },
      ctx,
      async (operationId) => {
        const p = await loadPayment(scope, id);
        if (p.status === "requires_action") {
          const c = await move(scope, p, "cancelled", "api", ctx, { operation_id: operationId });
          if (!c)
            throw new ApiError(409, "invalid_state", "Payment changed concurrently", true, id);
          return {
            status: 200,
            body: { ...paymentResource(c), operation: { type: "cancel", outcome: "succeeded" } },
            payment_id: id,
          };
        }
        if (p.status !== "authorized") {
          throw new ApiError(
            409,
            "invalid_state",
            `Cannot cancel a payment in status ${p.status}`,
            false,
            id,
          );
        }
        const pending = await move(scope, p, "cancel_started", "api", ctx, {
          operation_id: operationId,
        });
        if (!pending) {
          await guard(scope, "stale_transition_rejected", id, "payment.cancel");
          throw new ApiError(409, "invalid_state", "Payment changed concurrently", true, id);
        }
        const attempt = (await deps.store.listAttempts(scope, id)).find(
          (a) => a.attempt_id === p.active_attempt_id,
        );
        if (!attempt?.provider_reference)
          throw new Error("authorized payment without provider reference");
        const r = await lifecycleOutcome(() =>
          processorFor(attempt.processor_id).voidAuthorization({
            provider_operation_key: `${id}:void:${operationId}`,
            provider_reference: attempt.provider_reference!,
          }),
        );
        const detail = { operation_id: operationId, outcome: r.outcome };
        const final =
          r.outcome === "succeeded"
            ? await move(scope, pending, "cancel_succeeded", "provider_result", ctx, detail)
            : r.outcome === "failed"
              ? await move(scope, pending, "cancel_failed", "provider_result", ctx, {
                  ...detail,
                  raw_code: r.raw_code,
                })
              : pending;
        if (!final) throw new Error("payment changed concurrently during cancel");
        if (r.outcome === "unknown")
          await enqueue(scope, id, "verify_cancel", "cancel_outcome_unknown");
        return {
          status: r.outcome === "unknown" ? 202 : 200,
          body: {
            ...paymentResource(final),
            operation: {
              type: "cancel",
              outcome: r.outcome,
              ...("raw_code" in r ? { raw_code: r.raw_code } : {}),
            },
          },
          payment_id: id,
        };
      },
    );
  }

  // ---------------------------------------------------------------- recovery (system job)
  const SYS: Ctx = { request_id: "req_recovery", correlation_id: null };

  async function recoverOperation(op: OperationRow): Promise<"recovered" | "released"> {
    const scope: Scope = { merchant_id: op.merchant_id, environment: op.environment };
    if (!op.payment_id) {
      // Nothing was created: the key can safely be retried by the merchant.
      await deps.store.releaseOperation(op.operation_id);
      return "released";
    }
    let p = await loadPayment(scope, op.payment_id);
    let response: { status: number; body: unknown };
    if (op.operation_type === "payment.create" || op.operation_type === "payment.authenticate") {
      const credential = await deps.store.getCredential(scope, p.credential_id);
      if (!credential) throw new Error(`credential missing for ${p.payment_id}`);
      const policy = await policyOf(scope, p);
      const f: Flow = {
        scope,
        ctx: null,
        source: "recovery",
        operationId: op.operation_id,
        policy,
        credential,
      };
      const attempts = await deps.store.listAttempts(scope, p.payment_id);
      if (p.status === "routing" && attempts.length === 0) {
        p = await routeAttempt(f, p, 1, null); // crashed before any intent: route now
      } else if (p.status === "routing" || p.status === "authorizing") {
        const attempt =
          attempts.find((a) => a.attempt_id === p.active_attempt_id) ?? attempts.at(-1)!;
        if (p.status === "routing") {
          p = (await move(
            scope,
            p,
            "route_selected",
            "recovery",
            null,
            { processor: attempt.processor_id, recovered: true },
            { processor_id: attempt.processor_id, active_attempt_id: attempt.attempt_id },
          ))!;
        }
        // Re-send with the SAME provider operation key: the provider's idempotency returns the
        // original result if it executed, or executes it once if the request never arrived.
        const resume =
          op.operation_type === "payment.authenticate" && attempt.authentication_id
            ? { authentication_id: attempt.authentication_id }
            : undefined;
        p = await sendAndApply(
          op.operation_type === "payment.authenticate"
            ? { ...f, policy: { ...policy, retry_budget: 0 } }
            : f,
          p,
          attempt,
          resume,
        );
      }
      if (op.operation_type === "payment.create") {
        try {
          response = await createResult(scope, p);
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          response = { status: e.status, body: errorBody(e, SYS) };
        }
      } else {
        response = {
          status: p.status === "unknown" ? 202 : 200,
          body: { ...paymentResource(p), operation: { type: "authentication", recovered: true } },
        };
      }
    } else {
      // Capture / cancel: never re-decided here; in-flight states are verified via the queue.
      if (p.status === "capture_pending")
        await enqueue(scope, p.payment_id, "verify_capture", "recovered_after_crash");
      if (p.status === "cancel_pending")
        await enqueue(scope, p.payment_id, "verify_cancel", "recovered_after_crash");
      const pendingState = p.status === "capture_pending" || p.status === "cancel_pending";
      response = {
        status: pendingState ? 202 : 200,
        body: {
          ...paymentResource(p),
          operation: {
            type: op.operation_type === "payment.capture" ? "capture" : "cancel",
            outcome: pendingState ? "unknown" : "recovered",
          },
        },
      };
    }
    await deps.store.completeOperation(op.operation_id, {
      response_status: response.status,
      response_body: response.body,
      payment_id: p.payment_id,
    });
    return "recovered";
  }

  async function recover(opts: { limit?: number } = {}): Promise<RecoverySummary> {
    const limit = opts.limit ?? 100;
    const s: RecoverySummary = {
      expired_operations: 0,
      recovered: 0,
      released: 0,
      unresolved_checked: 0,
      resolved: 0,
      rescheduled: 0,
      exhausted: 0,
    };
    for (const op of await deps.store.listExpiredOperations(now(), limit, deps.runId ?? null)) {
      s.expired_operations++;
      if (!(await deps.store.takeOverLease(op.operation_id, owner, now(), later(leaseMs))))
        continue;
      const r = await recoverOperation({ ...op, lease_owner: owner });
      s[r]++;
    }
    for (const item of await deps.store.listDueUnresolved(now(), limit, deps.runId ?? null)) {
      s.unresolved_checked++;
      const scope: Scope = { merchant_id: item.merchant_id, environment: item.environment };
      const p = await deps.store.getPayment(scope, item.payment_id);
      const after = p ? await verify(scope, p, "recovery") : null;
      const stillOpen =
        after && ["unknown", "capture_pending", "cancel_pending"].includes(after.status);
      if (!stillOpen) {
        await deps.store.updateUnresolved(
          item.item_id,
          {
            status: "resolved",
            checks: item.checks + 1,
            resolution: after ? `status_${after.status}` : "payment_missing",
          },
          now(),
        );
        s.resolved++;
      } else if (item.checks + 1 >= item.max_checks) {
        // Bounded: stop polling and leave it for manual review. Never guessed as failed.
        await deps.store.updateUnresolved(
          item.item_id,
          { status: "exhausted", checks: item.checks + 1, resolution: "manual_review_required" },
          now(),
        );
        s.exhausted++;
      } else {
        const delay = Math.min(queueCfg.baseDelayMs * 2 ** (item.checks + 1), queueCfg.maxDelayMs);
        await deps.store.updateUnresolved(
          item.item_id,
          { checks: item.checks + 1, next_check_at: later(delay) },
          now(),
        );
        s.rescheduled++;
      }
    }
    return s;
  }

  // ---------------------------------------------------------------- M7 read API + sessions
  const readApi = createReadApi({
    store: deps.store,
    fx: deps.fx,
    clock,
    marginBpsFor: (scope: Scope) => deps.marginBpsFor(scope.merchant_id),
  });

  // ------------------------------------------------------------- M7b preview
  /** Score a hypothetical payment exactly as routing would (no attempt, no probe reserved). */
  async function previewRoute(scope: Scope, input: RoutePreviewInput) {
    const credential = (await deps.store.getCredential(scope, input.credential_id))!;
    const at = now();
    const p = {
      ...scope,
      payment_id: "pay_preview",
      amount_minor: input.amount_minor,
      currency: input.currency,
      created_at: at,
    } as PaymentRow;
    const { evaluation, selection, health } = evaluate(
      { scope, ctx: null, source: "api", operationId: null, policy: input.policy, credential },
      p,
      [],
    );
    return {
      evaluation,
      selection: {
        strategy: selection.strategy,
        selected: selection.selected?.processor_id ?? null,
        ranking: selection.ranking,
        tie_break_rule: selection.tie_break_rule,
      },
      health: healthEvidence(health, selection.selected?.processor_id ?? null),
      credential: {
        credential_id: credential.credential_id,
        issuer_country: credential.issuer_country,
        card_network: credential.card_network,
        funding_type: credential.funding_type,
        token_type: credential.token_type,
        status: credential.status,
      },
      evaluated_at: at,
    };
  }

  const opsApi = createOpsApi({
    store: deps.store,
    registry: deps.registry,
    pricing: deps.pricing,
    clock,
    ...(deps.health ? { health: deps.health } : {}),
    ...(deps.simulation ? { simulation: deps.simulation } : {}),
    authorize,
    runId: deps.runId ?? null,
    preview: previewRoute,
    activePolicy,
  });

  const experimentsApi = createExperimentsApi({
    store: deps.store,
    clock,
    authorize,
    ...(deps.experiments ? { jobs: deps.experiments } : {}),
  });

  async function routeRead(req: Request, ctx: Ctx, path: string): Promise<Response | null> {
    const ops = await opsApi.route(req, ctx, path);
    if (ops) return ops;
    const exp = await experimentsApi.route(req, ctx, path);
    if (exp) return exp;
    const method = req.method;
    if (path === "/api/v1/session") {
      if (!deps.sessionSecret) throw new ApiError(404, "route_not_found", "No such endpoint");
      if (method === "POST") {
        checkOrigin(req);
        const body = parseWith(
          z.object({ user_id: z.string().regex(/^usr_[a-z0-9_]+$/) }).strict(),
          await readJson(req),
        );
        const user = await deps.store.getUser(body.user_id);
        if (!user || user.disabled_at)
          throw new ApiError(401, "unauthenticated", "Unknown synthetic user");
        const token = signSession(user.user_id, deps.sessionSecret, clock.now().getTime());
        return respond(
          200,
          { user: { user_id: user.user_id, display_name: user.display_name, role: user.role } },
          ctx,
          {
            "set-cookie": sessionCookie(token, undefined, deps.publicDemo === true),
          },
        );
      }
      if (method === "DELETE") {
        checkOrigin(req);
        return respond(200, { signed_out: true }, ctx, {
          "set-cookie": clearedSessionCookie(deps.publicDemo === true),
        });
      }
      throw new ApiError(405, "method_not_allowed", `${method} not allowed here`);
    }
    if (path === "/api/v1/me" && method === "GET") {
      const p = await authorize(req, "read");
      const user = p.user_id ? await deps.store.getUser(p.user_id) : null;
      const perms = (Object.keys(PERMISSIONS) as Permission[]).filter((x) => permits(p, x));
      return respond(
        200,
        {
          kind: p.kind,
          role: p.role,
          user: user && { user_id: user.user_id, display_name: user.display_name },
          scope: { merchant_id: p.merchant_id, environment: p.environment },
          permissions: perms,
          public_demo: deps.publicDemo === true,
        },
        ctx,
      );
    }
    const a = /^\/api\/v1\/analytics\/(summary|breakdown|definitions)$/.exec(path);
    if (a) {
      if (method !== "GET")
        throw new ApiError(405, "method_not_allowed", `${method} not allowed here`);
      const scope = await authenticate(req, "read");
      if (a[1] === "summary") return readApi.summary(req, ctx, scope);
      if (a[1] === "breakdown") return readApi.breakdown(req, ctx, scope);
      return readApi.definitions(req, ctx);
    }
    if (path === "/api/v1/runs" && method === "GET") {
      return readApi.runs(req, ctx, await authenticate(req, "read"));
    }
    if (path === "/api/v1/payments" && method === "GET") {
      const csv = new URL(req.url).searchParams.get("format") === "csv";
      return readApi.listPayments(req, ctx, await authenticate(req, csv ? "export" : "read"));
    }
    const t = /^\/api\/v1\/payments\/([A-Za-z0-9_]+)\/trace$/.exec(path);
    if (t && method === "GET")
      return readApi.trace(req, ctx, await authenticate(req, "read"), t[1]!);
    return null;
  }

  // ---------------------------------------------------------------- router
  async function handle(req: Request): Promise<Response> {
    const ctx: Ctx = {
      request_id: newId("req"),
      correlation_id: sanitizeCorrelation(req.headers.get("x-correlation-id")),
    };
    try {
      const path = new URL(req.url).pathname.replace(/\/+$/, "");
      const hook = /^\/api\/v1\/webhooks\/providers\/([A-Za-z0-9_]+)$/.exec(path);
      if (hook) {
        if (req.method === "POST") return await receiveWebhook(req, ctx, hook[1]!);
        throw new ApiError(405, "method_not_allowed", `${req.method} not allowed here`);
      }
      const read = await routeRead(req, ctx, path);
      if (read) return read;
      const m =
        /^\/api\/v1\/payments(?:\/([A-Za-z0-9_]+)(?:\/(attempts|capture|cancel|authentication))?)?$/.exec(
          path,
        );
      if (!m) throw new ApiError(404, "route_not_found", "No such endpoint");
      const [, id, sub] = m;
      if (!id) {
        if (req.method === "POST") return await createPayment(req, ctx);
      } else if (!sub) {
        if (req.method === "GET") return await getPayment(req, ctx, id);
      } else if (sub === "attempts") {
        if (req.method === "GET") return await listAttempts(req, ctx, id);
      } else if (sub === "capture") {
        if (req.method === "POST") return await capturePayment(req, ctx, id);
      } else if (sub === "cancel") {
        if (req.method === "POST") return await cancelPayment(req, ctx, id);
      } else if (sub === "authentication") {
        if (req.method === "POST") return await authenticatePayment(req, ctx, id);
      }
      throw new ApiError(405, "method_not_allowed", `${req.method} not allowed here`);
    } catch (e) {
      if (e instanceof ApiError) return respond(e.status, errorBody(e, ctx), ctx);
      if (e instanceof SimulatedCrash) throw e; // tests: the "process" dies here
      // Never leak internals; the request id links to server logs.
      console.error(
        JSON.stringify({
          level: "error",
          request_id: ctx.request_id,
          error: e instanceof Error ? e.message : "unknown",
        }),
      );
      return respond(
        500,
        errorBody(new ApiError(500, "internal_error", "Internal error", true), ctx),
        ctx,
      );
    }
  }

  return { handle, recover, tick, processDueEvents, replayEvent };
}

/** Next.js / test entry point: the HTTP handler only. */
export function createApiHandler(deps: ApiDeps): (req: Request) => Promise<Response> {
  return createPaymentService(deps).handle;
}

function sanitizeCorrelation(v: string | null): string | null {
  return v && /^[A-Za-z0-9_.:-]{1,100}$/.test(v) ? v : null;
}

function interpretAuthorization(r: AuthorizationResult): {
  attemptStatus: AttemptStatus;
  evt: PaymentEvent;
  failure_reason: string | null;
} {
  switch (r.outcome) {
    case "authorized":
      return { attemptStatus: "authorized", evt: "auth_authorized", failure_reason: null };
    case "declined":
      return {
        attemptStatus: "confirmed_failure",
        evt: "auth_declined",
        failure_reason: r.normalized_reason,
      };
    case "requires_action":
      return {
        attemptStatus: "requires_action",
        evt: "auth_requires_action",
        failure_reason: null,
      };
    case "rejected":
      return {
        attemptStatus: "rejected_not_executed",
        evt: "auth_declined",
        failure_reason: `provider_rejected_${r.raw_code}`,
      };
    case "unknown":
      return { attemptStatus: "unknown", evt: "auth_unknown", failure_reason: null };
  }
}

export type { PaymentStatus };
