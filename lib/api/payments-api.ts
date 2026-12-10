import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Clock } from "../clock.ts";
import type { CapabilityRegistry } from "../eligibility/registry.ts";
import type { EstimatorModel } from "../estimation/hierarchical.ts";
import type { FxSnapshot } from "../money/fx.ts";
import type { PricingBook } from "../pricing/agreements.ts";
import {
  evaluateRoutes,
  selectStaticPreference,
  type RoutingEvaluation,
} from "../routing/candidates.ts";
import { MAX_AMOUNT_MINOR } from "../money/currency.ts";
import { resolveFromStatus } from "../payments/attempt-recorder.ts";
import { type PaymentEvent, type PaymentStatus, transition } from "../payments/state-machine.ts";
import { Currency, type ProviderId } from "../payments/types.ts";
import type {
  AuthorizationResult,
  LifecycleResult,
  PaymentProcessor,
} from "../processors/contract.ts";
import {
  DuplicateOrderError,
  type AttemptRow,
  type AttemptStatus,
  type OperationRow,
  type OperationType,
  type PaymentEventRow,
  type PaymentRow,
  type PaymentStore,
  type Scope,
} from "../store/types.ts";
import { hashApiKey, parseBearer } from "./keys.ts";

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
 * Routing (M4): eligibility → per-candidate approval estimate, fee and expected contribution →
 * selection by the merchant's static preference, with NO failover (M5 adds the strategies).
 * The full evaluation is persisted as a routing decision before the provider call.
 */

export interface ApiDeps {
  store: PaymentStore;
  processors: Partial<Record<ProviderId, PaymentProcessor>>;
  registry: CapabilityRegistry;
  pricing: PricingBook;
  fx: FxSnapshot;
  /** Approval estimator trained on logged observations (an empty model = no-history fallback). */
  model: EstimatorModel;
  /** Static processor preference per merchant (M3/M4 policy). */
  preferenceFor: (merchantId: string) => ProviderId[];
  /** Pre-processing contribution margin, basis points. */
  marginBpsFor: (merchantId: string) => number;
  clock: Clock;
  /** Override for deterministic ids in tests. */
  newId?: (prefix: string) => string;
}

const POLICY_VERSION = "static_preference.v2";
const MAX_BODY_BYTES = 64 * 1024;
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

// ------------------------------------------------------------------ HTTP plumbing

interface Ctx {
  request_id: string;
  correlation_id: string | null;
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly payment_id: string | null = null,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

function errorBody(e: ApiError, ctx: Ctx) {
  return {
    error: {
      code: e.code,
      message: e.message,
      request_id: ctx.request_id,
      retryable: e.retryable,
      ...(e.payment_id ? { payment_id: e.payment_id } : {}),
      ...(e.details !== undefined ? { details: e.details } : {}),
    },
  };
}

function respond(status: number, body: unknown, ctx: Ctx, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-request-id": ctx.request_id,
    "cache-control": "no-store",
    ...extra,
  };
  if (ctx.correlation_id) headers["x-correlation-id"] = ctx.correlation_id;
  return new Response(JSON.stringify(body), { status, headers });
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    throw new ApiError(413, "payload_too_large", "Request body exceeds 64 KiB");
  }
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Request body is not valid JSON");
  }
}

function parseWith<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw new ApiError(400, "validation_error", "Request body failed validation", false, null, {
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}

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
    estimated_fee_minor: a.estimated_fee_minor,
    actual_fee_minor: a.actual_fee_minor,
    fee_currency: a.fee_currency,
    pricing_version: a.pricing_version,
    created_at: a.created_at,
    updated_at: a.updated_at,
  };
}

// ------------------------------------------------------------------ routing evidence

function candidateEvidence(e: RoutingEvaluation) {
  return e.candidates.map((c) => ({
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
  }));
}

// ------------------------------------------------------------------ handler

export function createApiHandler(deps: ApiDeps): (req: Request) => Promise<Response> {
  const newId = deps.newId ?? ((prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "")}`);
  const now = () => deps.clock.now().toISOString();

  async function authenticate(req: Request): Promise<Scope> {
    const parsed = parseBearer(req.headers.get("authorization"));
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
    return { merchant_id: row.merchant_id, environment: row.environment };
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

  /**
   * Run a mutating operation exactly once per (scope, type, Idempotency-Key).
   * `work` returns the response to store and send; replays return it with HTTP 200.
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
      created_at: now(),
      completed_at: null,
    };
    const claim = await deps.store.claimOperation(op);
    if (!claim.claimed) {
      const existing = claim.existing;
      if (existing.request_hash !== request_hash) {
        throw new ApiError(
          409,
          "idempotency_conflict",
          "This Idempotency-Key was used with a different request",
          false,
          existing.payment_id,
        );
      }
      if (existing.status === "in_progress") {
        throw new ApiError(
          409,
          "idempotency_in_progress",
          "The original request with this Idempotency-Key is still in progress",
          true,
          existing.payment_id,
        );
      }
      return respond(200, existing.response_body, ctx, { "idempotent-replayed": "true" });
    }
    let result: { status: number; body: unknown; payment_id: string | null };
    try {
      result = await work(operation_id);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e; // leave in_progress: recovery job (M6) resolves it
      result = { status: e.status, body: errorBody(e, ctx), payment_id: e.payment_id };
    }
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
  ): Omit<PaymentEventRow, "payment_id" | "previous_status" | "new_status"> {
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

  // ---------------------------------------------------------------- POST /payments
  async function createPayment(req: Request, ctx: Ctx): Promise<Response> {
    const scope = await authenticate(req);
    const key = idempotencyKey(req);
    const body = parseWith(CreatePaymentBody, await readJson(req));
    if (body.metadata && Object.values(body.metadata).some((v) => PAN_LIKE.test(v))) {
      throw new ApiError(
        422,
        "sensitive_data_rejected",
        "Metadata must not contain card-number-like values",
      );
    }

    return once(scope, "payment.create", key, { path: "POST /payments", body }, ctx, async () => {
      const credential = await deps.store.getCredential(scope, body.credential_id);
      if (!credential) {
        throw new ApiError(422, "credential_not_found", "Unknown credential for this merchant");
      }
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
        policy_version: POLICY_VERSION,
        created_at: created,
        updated_at: created,
      };
      try {
        await deps.store.insertPayment(base, {
          ...event("created", "api", ctx, { order_id: body.order_id }),
          payment_id,
          previous_status: null,
          new_status: "routing",
        });
      } catch (e) {
        if (e instanceof DuplicateOrderError) {
          throw new ApiError(409, "duplicate_order", "This order_id already has a payment");
        }
        throw e;
      }

      const preference = deps.preferenceFor(scope.merchant_id);
      const evaluation = evaluateRoutes(
        {
          merchant_id: scope.merchant_id,
          amount_minor: body.amount_minor,
          currency: body.currency,
          at: created,
          credential,
          allowed: preference.filter((p) => deps.processors[p] !== undefined),
          margin_bps: deps.marginBpsFor(scope.merchant_id),
        },
        { registry: deps.registry, pricing: deps.pricing, fx: deps.fx, model: deps.model },
      );
      const selection = selectStaticPreference(evaluation, preference);
      const decision = {
        decision_id: newId("rdec"),
        payment_id,
        strategy: selection.strategy,
        policy_version: POLICY_VERSION,
        registry_version: evaluation.versions.registry,
        pricing_book: evaluation.versions.pricing_book,
        model_version: evaluation.versions.model,
        fx_snapshot_id: evaluation.versions.fx_snapshot,
        tie_break_rule: selection.tie_break_rule,
        selection_propensity: selection.selection_propensity,
        candidates: candidateEvidence(evaluation),
        excluded: evaluation.excluded,
        created_at: created,
      };

      if (!selection.selected) {
        const reason =
          evaluation.excluded.length > 0 &&
          evaluation.excluded.every((e) => e.reason === "credential_expired")
            ? "credential_expired"
            : "no_eligible_route";
        await deps.store.insertRoutingDecision({
          ...decision,
          attempt_id: null,
          selected_processor: null,
        });
        const failed = await move(
          scope,
          base,
          "no_eligible_route",
          "api",
          ctx,
          {
            reason,
            decision_id: decision.decision_id,
            registry_version: evaluation.versions.registry,
          },
          { failure_reason: reason },
        );
        throw new ApiError(
          422,
          "no_eligible_route",
          `No eligible route (${reason}); no authorization was attempted`,
          false,
          payment_id,
          { payment: failed ? paymentResource(failed) : undefined, excluded: evaluation.excluded },
        );
      }
      const chosen = selection.selected;

      // Persist intent (attempt + fee estimate, decision evidence, route on the payment)
      // BEFORE the provider call.
      const attempt_id = newId("att");
      const provider_operation_key = `${payment_id}:auth:1`;
      await deps.store.insertAttempt({
        attempt_id,
        payment_id,
        attempt_index: 1,
        processor_id: chosen.processor_id,
        account_id: chosen.account_id,
        provider_operation_key,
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
        created_at: now(),
        updated_at: now(),
      });
      await deps.store.insertRoutingDecision({
        ...decision,
        attempt_id,
        selected_processor: chosen.processor_id,
      });

      const authorizing = await move(
        scope,
        base,
        "route_selected",
        "api",
        ctx,
        {
          processor: chosen.processor_id,
          decision_id: decision.decision_id,
          policy_version: POLICY_VERSION,
        },
        { processor_id: chosen.processor_id, active_attempt_id: attempt_id },
      );
      if (!authorizing) throw new Error("payment changed concurrently during creation");
      let result: AuthorizationResult;
      try {
        result = await processorFor(chosen.processor_id).authorize({
          provider_operation_key,
          merchant_reference: payment_id,
          attempt_id,
          amount_minor: body.amount_minor,
          currency: body.currency,
          credential: {
            credential_id: credential.credential_id,
            token_type: credential.token_type,
            token_provider: credential.token_provider,
            card_network: credential.card_network,
            issuer_country: credential.issuer_country,
            funding_type: credential.funding_type,
          },
          capture_method: "manual",
        });
      } catch {
        // We cannot know whether the provider executed: unknown, never failure.
        result = {
          outcome: "unknown",
          provider_reference: null,
          error: "connection_reset",
          normalized_reason: "unknown_outcome",
          latency_ms: 0,
        };
      }

      const { attemptStatus, evt, failure_reason } = interpretAuthorization(result);
      await deps.store.updateAttempt(
        attempt_id,
        {
          status: attemptStatus,
          provider_reference: result.provider_reference,
          raw_code: "raw_code" in result ? result.raw_code : null,
          normalized_reason: "normalized_reason" in result ? result.normalized_reason : null,
          failure_class: result.outcome === "declined" ? result.failure_class : null,
          latency_ms: result.latency_ms,
        },
        now(),
      );
      const final = await move(
        scope,
        authorizing,
        evt,
        "provider_result",
        ctx,
        {
          outcome: result.outcome,
          attempt_id,
        },
        failure_reason ? { failure_reason } : {},
      );
      if (!final) throw new Error("payment changed concurrently during authorization");

      const resource: Record<string, unknown> = paymentResource(final);
      if (result.outcome === "requires_action") resource.next_action = result.next_action;
      return { status: final.status === "unknown" ? 202 : 201, body: resource, payment_id };
    });
  }

  // ---------------------------------------------------------------- GET /payments/{id}
  /** Resolve in-flight states from authoritative provider status (lazy verification). */
  async function verify(scope: Scope, p: PaymentRow): Promise<PaymentRow> {
    if (!p.processor_id || !p.active_attempt_id) return p;
    if (!["unknown", "capture_pending", "cancel_pending"].includes(p.status)) return p;
    const attempts = await deps.store.listAttempts(scope, p.payment_id);
    const attempt = attempts.find((a) => a.attempt_id === p.active_attempt_id);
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
      await deps.store.updateAttempt(
        attempt.attempt_id,
        {
          status: resolved,
          provider_reference: status.provider_reference,
          raw_code: status.raw_code,
          ...(resolved === "authorized" ? { normalized_reason: "approved" as const } : {}),
        },
        now(),
      );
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
          "status_verification",
          null,
          detail,
          evt === "auth_declined" ? { failure_reason: "confirmed_by_status_lookup" } : {},
        )) ?? p
      );
    }
    if (p.status === "capture_pending" && status.status === "captured") {
      return (
        (await move(scope, p, "capture_succeeded", "status_verification", null, detail, {
          amount_captured_minor: status.amount_captured_minor,
        })) ?? p
      );
    }
    if (p.status === "cancel_pending" && status.status === "voided") {
      return (await move(scope, p, "cancel_succeeded", "status_verification", null, detail)) ?? p;
    }
    return p;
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
          strategy: d.strategy,
          selected_processor: d.selected_processor,
          tie_break_rule: d.tie_break_rule,
          selection_propensity: d.selection_propensity,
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

  // ---------------------------------------------------------------- lifecycle
  async function lifecycleOutcome(call: () => Promise<LifecycleResult>): Promise<LifecycleResult> {
    try {
      return await call();
    } catch {
      return { outcome: "unknown", provider_reference: null, error: "timeout", latency_ms: 0 };
    }
  }

  async function capturePayment(req: Request, ctx: Ctx, id: string): Promise<Response> {
    const scope = await authenticate(req);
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
        if (!pending)
          throw new ApiError(409, "invalid_state", "Payment changed concurrently", true, id);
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
    const scope = await authenticate(req);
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
        if (!pending)
          throw new ApiError(409, "invalid_state", "Payment changed concurrently", true, id);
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

  // ---------------------------------------------------------------- router
  return async function handle(req: Request): Promise<Response> {
    const ctx: Ctx = {
      request_id: newId("req"),
      correlation_id: sanitizeCorrelation(req.headers.get("x-correlation-id")),
    };
    try {
      const path = new URL(req.url).pathname.replace(/\/+$/, "");
      const m = /^\/api\/v1\/payments(?:\/([A-Za-z0-9_]+)(?:\/(attempts|capture|cancel))?)?$/.exec(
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
      }
      throw new ApiError(405, "method_not_allowed", `${req.method} not allowed here`);
    } catch (e) {
      if (e instanceof ApiError) return respond(e.status, errorBody(e, ctx), ctx);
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
  };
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
