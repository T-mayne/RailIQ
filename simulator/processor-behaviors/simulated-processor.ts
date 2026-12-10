import { createHash } from "node:crypto";
import type { Clock, VirtualClock } from "../../lib/clock.ts";
import { isCurrencyCode, type CurrencyCode } from "../../lib/money/currency.ts";
import { rngFor } from "../../lib/random/seeded.ts";
import type {
  AuthorizationRequest,
  AuthorizationResult,
  CaptureRequest,
  CaptureResult,
  LifecycleResult,
  PaymentProcessor,
  ProcessorHealth,
  ProcessorPaymentStatus,
  ProviderPaymentState,
  RefundRequest,
  RefundResult,
  VoidRequest,
  VoidResult,
} from "../../lib/processors/contract.ts";
import type { ProviderId } from "../../lib/payments/types.ts";
import { PROVIDER_BEHAVIOR_V1, RAW_CODES, type ProviderBehavior } from "../hidden/behavior.ts";
import type { HiddenWorld } from "../hidden/world.ts";
import {
  resolveConditions,
  type Injection,
  type ProviderConditions,
  type RequestScope,
} from "../scenarios/scenario.ts";

/**
 * An independent simulated processor (Section 06).
 *
 * It owns its own store of payments and idempotency keys. RailIQ can only see that state
 * through the PaymentProcessor contract. Crucially, the provider's TRUE outcome is stored
 * before delivery; the delivery can then be lost (timeout / lost response), which is how an
 * authorization can exist at the provider while RailIQ only knows "unknown".
 */

export interface ProviderPaymentRecord {
  provider_reference: string;
  provider_operation_key: string;
  merchant_reference: string;
  credential_id: string;
  amount_minor: number;
  currency: CurrencyCode;
  status: ProviderPaymentState;
  raw_code: string;
  amount_authorized_minor: number;
  amount_captured_minor: number;
  amount_refunded_minor: number;
  authentication_id: string | null;
  authentication_state: "none" | "pending" | "succeeded" | "failed";
  created_at: string;
  updated_at: string;
  /** Virtual time at which status lookups can see this record (eventual consistency). */
  visible_at: string;
}

/**
 * A provider-side event. Carries a status snapshot and a per-payment sequence number so a
 * consumer can detect stale or out-of-order events (spec §14). Delivered by EventDeliveryChannel.
 */
export interface ProviderEvent {
  event_id: string;
  provider_id: ProviderId;
  type:
    | "authorization.succeeded"
    | "authorization.failed"
    | "payment.requires_action"
    | "capture.succeeded"
    | "refund.succeeded"
    | "authorization.voided";
  provider_reference: string;
  provider_operation_key: string;
  merchant_reference: string;
  /** Provider status immediately after the change that produced this event. */
  status: ProviderPaymentState;
  raw_code: string;
  amount_authorized_minor: number;
  amount_captured_minor: number;
  amount_refunded_minor: number;
  currency: CurrencyCode;
  /** Monotonic per provider_reference, starting at 1. */
  sequence: number;
  created_at: string;
}

interface StoredOperation {
  request_hash: string;
  provider_reference: string | null;
  /** The provider's true response, which may not have been delivered. */
  true_result: AuthorizationResult | LifecycleResult;
}

export interface SimulatedProcessorOptions {
  providerId: ProviderId;
  world: HiddenWorld;
  clock: Clock | VirtualClock;
  behavior?: ProviderBehavior;
}

function hashRequest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export class SimulatedProcessor implements PaymentProcessor {
  readonly providerId: ProviderId;
  readonly environment = "simulation" as const;

  private readonly behavior: ProviderBehavior;
  private readonly world: HiddenWorld;
  private readonly clock: Clock | VirtualClock;

  // Independent provider-side state.
  private readonly payments = new Map<string, ProviderPaymentRecord>();
  private readonly operations = new Map<string, StoredOperation>();
  private readonly deliveries = new Map<string, number>();
  private readonly authentications = new Map<string, string>(); // authentication_id -> ref
  private readonly outbox: ProviderEvent[] = [];
  private readonly sequences = new Map<string, number>();
  private readonly minuteCounts = new Map<number, number>();
  private referenceCounter = 0;

  constructor(opts: SimulatedProcessorOptions) {
    this.providerId = opts.providerId;
    this.world = opts.world;
    this.clock = opts.clock;
    this.behavior = opts.behavior ?? PROVIDER_BEHAVIOR_V1[opts.providerId];
  }

  // ---------------------------------------------------------------- contract methods

  async authorize(request: AuthorizationRequest): Promise<AuthorizationResult> {
    if (!this.isValidAuthorization(request)) {
      return {
        outcome: "rejected",
        provider_reference: null,
        raw_code: "invalid_request",
        latency_ms: 20,
      };
    }
    const key = request.provider_operation_key;
    const delivery = this.nextDelivery(key);
    const injection = delivery === 1 ? this.injectionFor(request.merchant_reference) : undefined;
    const scope = scopeOf(request);
    const conditions = this.conditions(scope);
    const latency = this.sampleLatency(
      request.merchant_reference,
      "authorize",
      delivery,
      conditions.latency_multiplier,
    );

    // 1. Request lost in transit: nothing reaches the provider, nothing is recorded.
    const lostRequest =
      injection?.kind === "request_lost" ||
      rngFor(
        this.seed,
        "lost_request",
        request.merchant_reference,
        this.providerId,
        delivery,
      ).chance(this.behavior.lost_request_rate);
    if (lostRequest) {
      this.advance(this.behavior.timeout_ms);
      return this.timeout();
    }

    // 2. Provider-side idempotency.
    const requestHash = hashRequest(request);
    let stored = this.operations.get(key);
    if (stored && stored.request_hash !== requestHash) {
      return {
        outcome: "rejected",
        provider_reference: null,
        raw_code: "idempotency_conflict",
        latency_ms: 25,
      };
    }
    if (!stored) {
      const trueResult = this.executeAuthorization(request, latency, injection, conditions);
      stored = {
        request_hash: requestHash,
        provider_reference: trueResult.provider_reference,
        true_result: trueResult,
      };
      this.operations.set(key, stored);
    }

    // 3. Delivery: the true result exists at the provider; the response may still be lost.
    const lostResponse =
      injection?.kind === "approved_then_response_lost" ||
      latency > this.behavior.timeout_ms ||
      rngFor(
        this.seed,
        "lost_response",
        request.merchant_reference,
        this.providerId,
        delivery,
      ).chance(conditions.lost_response_rate ?? this.behavior.lost_response_rate);
    if (lostResponse) {
      // RailIQ waits the full timeout before giving up on the response.
      this.advance(this.behavior.timeout_ms);
      return this.timeout();
    }
    this.advance(latency);
    return { ...(stored.true_result as AuthorizationResult), latency_ms: latency };
  }

  async getPaymentStatus(reference: string): Promise<ProcessorPaymentStatus> {
    if (this.conditions().status_lookup_available === false) {
      return { lookup: "unavailable", definitive: false };
    }
    const ref = this.payments.has(reference)
      ? reference
      : this.operations.get(reference)?.provider_reference;
    const record = ref ? this.payments.get(ref) : undefined;
    if (!record || new Date(record.visible_at) > this.clock.now()) {
      return { lookup: "ok", found: false, definitive: false };
    }
    return {
      lookup: "ok",
      found: true,
      provider_reference: record.provider_reference,
      provider_operation_key: record.provider_operation_key,
      status: record.status,
      definitive: true,
      amount_authorized_minor: record.amount_authorized_minor,
      amount_captured_minor: record.amount_captured_minor,
      amount_refunded_minor: record.amount_refunded_minor,
      currency: record.currency,
      raw_code: record.raw_code,
    };
  }

  async capture(request: CaptureRequest): Promise<CaptureResult> {
    return this.lifecycle(request.provider_operation_key, request, (record) => {
      if (record.status !== "authorized") return "invalid_state";
      if (!Number.isSafeInteger(request.amount_minor) || request.amount_minor <= 0)
        return "invalid_amount";
      if (request.amount_minor > record.amount_authorized_minor - record.amount_captured_minor)
        return "amount_exceeds_authorized";
      record.amount_captured_minor += request.amount_minor;
      record.status = "captured";
      record.raw_code = "captured";
      this.emit("capture.succeeded", record);
      return null;
    });
  }

  async voidAuthorization(request: VoidRequest): Promise<VoidResult> {
    return this.lifecycle(request.provider_operation_key, request, (record) => {
      if (record.status !== "authorized") return "invalid_state";
      record.status = "voided";
      record.raw_code = "voided";
      this.emit("authorization.voided", record);
      return null;
    });
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    return this.lifecycle(request.provider_operation_key, request, (record) => {
      if (record.status !== "captured" && record.status !== "partially_refunded")
        return "invalid_state";
      if (!Number.isSafeInteger(request.amount_minor) || request.amount_minor <= 0)
        return "invalid_amount";
      if (record.amount_refunded_minor + request.amount_minor > record.amount_captured_minor)
        return "amount_exceeds_captured";
      record.amount_refunded_minor += request.amount_minor;
      record.status =
        record.amount_refunded_minor === record.amount_captured_minor
          ? "refunded"
          : "partially_refunded";
      record.raw_code = record.status;
      this.emit("refund.succeeded", record);
      return null;
    });
  }

  /**
   * Self-reported health considers only provider-wide conditions. Like a public status page,
   * it does not reveal account- or region-scoped degradation (spec §14).
   */
  async getHealth(): Promise<ProcessorHealth> {
    const c = this.conditions();
    const status = c.outage
      ? "outage"
      : (c.technical_error_multiplier ?? 1) > 1 || (c.latency_multiplier ?? 1) > 1
        ? "degraded"
        : "operational";
    return { provider_id: this.providerId, status, reported_at: this.clock.now().toISOString() };
  }

  // ------------------------------------------- simulation-only controls (not the contract)

  /**
   * The customer completes (or fails) the authentication challenge. Simulation-only:
   * represents the customer's browser/app, not something RailIQ can call on a real provider.
   * If `succeed` is omitted the hidden world decides.
   */
  completeAuthentication(authenticationId: string, succeed?: boolean): "succeeded" | "failed" {
    const ref = this.authentications.get(authenticationId);
    const record = ref ? this.payments.get(ref) : undefined;
    if (!record || record.authentication_state !== "pending") {
      throw new Error(`No pending authentication ${authenticationId}`);
    }
    const ok = succeed ?? this.world.authenticationSucceeds(record.merchant_reference);
    record.authentication_state = ok ? "succeeded" : "failed";
    record.updated_at = this.now();
    return record.authentication_state;
  }

  /** Independent inspection of provider-side state, for tests and the evaluator only. */
  inspect(reference: string): ProviderPaymentRecord | undefined {
    const ref = this.payments.has(reference)
      ? reference
      : this.operations.get(reference)?.provider_reference;
    const r = ref ? this.payments.get(ref) : undefined;
    return r ? structuredClone(r) : undefined;
  }

  inspectAll(): ProviderPaymentRecord[] {
    return [...this.payments.values()].map((r) => structuredClone(r));
  }

  events(): ProviderEvent[] {
    return this.outbox.map((e) => ({ ...e }));
  }

  /** Events from index `from` onward (incremental pull; avoids copying the whole outbox). */
  eventsSince(from: number): ProviderEvent[] {
    return this.outbox.slice(from).map((e) => ({ ...e }));
  }

  // ----------------------------------------------------------------------- internals

  private get seed(): number {
    return this.world.scenario.seed;
  }

  private conditions(scope?: RequestScope): ProviderConditions {
    return resolveConditions(this.world.scenario, this.providerId, this.clock.now(), scope);
  }

  /** Counts executed authorizations in the current virtual minute; true if over capacity. */
  private overCapacity(capacity: number | undefined): boolean {
    const minute = Math.floor(this.clock.now().getTime() / 60_000);
    const n = (this.minuteCounts.get(minute) ?? 0) + 1;
    this.minuteCounts.set(minute, n);
    return capacity !== undefined && n > capacity;
  }

  private injectionFor(paymentId: string): Injection | undefined {
    const forPayment = this.world.scenario.injections?.[paymentId];
    return forPayment?.[this.providerId] ?? forPayment?.["*"];
  }

  private now(): string {
    return this.clock.now().toISOString();
  }

  private advance(ms: number): void {
    if ("advance" in this.clock && typeof this.clock.advance === "function") this.clock.advance(ms);
  }

  private nextDelivery(key: string): number {
    const n = (this.deliveries.get(key) ?? 0) + 1;
    this.deliveries.set(key, n);
    return n;
  }

  private timeout(): AuthorizationResult {
    return {
      outcome: "unknown",
      provider_reference: null,
      error: "timeout",
      normalized_reason: "unknown_outcome",
      latency_ms: this.behavior.timeout_ms,
    };
  }

  private sampleLatency(paymentId: string, op: string, delivery: number, multiplier = 1): number {
    const rng = rngFor(this.seed, "latency", paymentId, this.providerId, op, delivery);
    const b = this.behavior;
    let ms = b.latency_median_ms * Math.exp(b.latency_sigma * rng.normal());
    if (rng.chance(b.latency_outlier_rate)) {
      const [lo, hi] = b.latency_outlier_multiplier;
      ms *= lo + rng.next() * (hi - lo);
    }
    ms *= multiplier;
    return Math.max(15, Math.round(ms));
  }

  private isValidAuthorization(r: AuthorizationRequest): boolean {
    return (
      typeof r.provider_operation_key === "string" &&
      r.provider_operation_key.length > 0 &&
      Number.isSafeInteger(r.amount_minor) &&
      r.amount_minor > 0 &&
      isCurrencyCode(r.currency)
    );
  }

  private newReference(): string {
    this.referenceCounter += 1;
    return `${this.providerId}_pi_${String(this.referenceCounter).padStart(8, "0")}`;
  }

  private emit(type: ProviderEvent["type"], record: ProviderPaymentRecord): void {
    const sequence = (this.sequences.get(record.provider_reference) ?? 0) + 1;
    this.sequences.set(record.provider_reference, sequence);
    this.outbox.push({
      event_id: `${this.providerId}_evt_${String(this.outbox.length + 1).padStart(8, "0")}`,
      provider_id: this.providerId,
      type,
      provider_reference: record.provider_reference,
      provider_operation_key: record.provider_operation_key,
      merchant_reference: record.merchant_reference,
      status: record.status,
      raw_code: record.raw_code,
      amount_authorized_minor: record.amount_authorized_minor,
      amount_captured_minor: record.amount_captured_minor,
      amount_refunded_minor: record.amount_refunded_minor,
      currency: record.currency,
      sequence,
      created_at: this.now(),
    });
  }

  /**
   * Decide the true outcome and persist provider-side state. Order of checks:
   * capability -> technical failure -> credential status -> blocked card ->
   * authentication -> shared issuer condition -> route-specific issuer decision.
   */
  private executeAuthorization(
    request: AuthorizationRequest,
    latency: number,
    injection: Injection | undefined,
    conditions: ProviderConditions,
  ): AuthorizationResult {
    const credential = this.world.credential(request.credential.credential_id);
    const pid = request.merchant_reference;

    // Resuming after customer authentication: continue the same provider payment.
    if (request.authentication) {
      const ref = this.authentications.get(request.authentication.authentication_id);
      const record = ref ? this.payments.get(ref) : undefined;
      if (
        !record ||
        record.merchant_reference !== pid ||
        record.amount_minor !== request.amount_minor ||
        record.currency !== request.currency
      ) {
        return {
          outcome: "rejected",
          provider_reference: null,
          raw_code: "invalid_request",
          latency_ms: latency,
        };
      }
      if (record.authentication_state !== "succeeded") {
        return this.settle(
          record,
          "declined",
          "authentication_failed",
          "authentication_failed",
          "issuer_decline",
          latency,
        );
      }
      return this.issuerDecision(record, request, latency, injection, true);
    }

    const record = this.createRecord(request, latency, conditions.status_visibility_lag_ms ?? 0);

    const capabilityFailure =
      !credential ||
      !this.behavior.supported_currencies.includes(request.currency) ||
      !this.behavior.supported_networks.includes(request.credential.card_network) ||
      !credential.compatible_providers.includes(this.providerId) ||
      (credential.token_type === "psp_token" && credential.token_provider !== this.providerId);
    if (capabilityFailure) {
      return this.settle(
        record,
        "failed",
        "not_supported",
        "route_not_supported",
        "capability",
        latency,
      );
    }

    if (injection?.kind === "provider_outage" || conditions.outage) {
      return this.settle(
        record,
        "failed",
        "service_unavailable",
        "processor_unavailable",
        "technical",
        latency,
      );
    }
    if (this.overCapacity(conditions.capacity_per_minute)) {
      return this.settle(
        record,
        "failed",
        "429_capacity_exceeded",
        "processor_unavailable",
        "technical",
        latency,
      );
    }
    const techRate =
      this.behavior.technical_error_rate * (conditions.technical_error_multiplier ?? 1);
    if (
      injection?.kind === "technical_failure" ||
      (injection?.kind !== "approve" &&
        injection?.kind !== "approved_then_response_lost" &&
        rngFor(this.seed, "technical", pid, this.providerId).chance(techRate))
    ) {
      return this.settle(
        record,
        "failed",
        "internal_processing_error",
        "confirmed_technical_failure",
        "technical",
        latency,
      );
    }

    return this.issuerDecision(record, request, latency, injection, false);
  }

  private issuerDecision(
    record: ProviderPaymentRecord,
    request: AuthorizationRequest,
    latency: number,
    injection: Injection | undefined,
    authenticated: boolean,
  ): AuthorizationResult {
    const credential = this.world.credential(request.credential.credential_id)!;
    const pid = request.merchant_reference;
    const forceApprove =
      injection?.kind === "approve" || injection?.kind === "approved_then_response_lost";

    if (credential.status === "expired") {
      return this.settle(
        record,
        "declined",
        "54_expired_card",
        "expired_card",
        "issuer_decline",
        latency,
      );
    }

    if (
      !authenticated &&
      !forceApprove &&
      (injection?.kind === "authentication_required" ||
        this.world.authenticationRequired(pid, credential))
    ) {
      const authenticationId = `${record.provider_reference}_auth`;
      record.authentication_id = authenticationId;
      record.authentication_state = "pending";
      this.authentications.set(authenticationId, record.provider_reference);
      record.status = "requires_action";
      record.raw_code = "authentication_required";
      this.emit("payment.requires_action", record);
      return {
        outcome: "requires_action",
        provider_reference: record.provider_reference,
        raw_code: "authentication_required",
        normalized_reason: "authentication_required",
        next_action: { type: "authenticate", authentication_id: authenticationId },
        latency_ms: latency,
      };
    }

    const shared =
      injection?.kind === "shared_issuer_decline"
        ? injection.reason
        : forceApprove
          ? null
          : this.world.sharedCondition(
              pid,
              credential,
              request.amount_minor,
              request.currency,
              this.clock.now(),
            );
    if (shared === "card_blocked") {
      return this.settle(
        record,
        "declined",
        "62_restricted_card",
        "issuer_retry_prohibited",
        "issuer_decline",
        latency,
      );
    }
    if (shared) {
      return this.settle(record, "declined", RAW_CODES[shared], shared, "issuer_decline", latency);
    }

    const approved =
      forceApprove ||
      this.world.routeApproves(
        pid,
        credential,
        this.providerId,
        request.amount_minor,
        request.currency,
        this.clock.now(),
      );
    if (!approved) {
      return this.settle(
        record,
        "declined",
        "05_do_not_honor",
        "unclassified_decline",
        "issuer_decline",
        latency,
      );
    }

    record.status = request.capture_method === "automatic" ? "captured" : "authorized";
    record.raw_code = "00_approved";
    record.amount_authorized_minor = request.amount_minor;
    if (request.capture_method === "automatic") record.amount_captured_minor = request.amount_minor;
    record.updated_at = this.now();
    this.emit("authorization.succeeded", record);
    return {
      outcome: "authorized",
      provider_reference: record.provider_reference,
      raw_code: "00_approved",
      normalized_reason: "approved",
      captured: request.capture_method === "automatic",
      latency_ms: latency,
    };
  }

  private createRecord(
    request: AuthorizationRequest,
    latency: number,
    lag: number,
  ): ProviderPaymentRecord {
    const now = this.clock.now();
    const record: ProviderPaymentRecord = {
      provider_reference: this.newReference(),
      provider_operation_key: request.provider_operation_key,
      merchant_reference: request.merchant_reference,
      credential_id: request.credential.credential_id,
      amount_minor: request.amount_minor,
      currency: request.currency,
      status: "failed",
      raw_code: "pending",
      amount_authorized_minor: 0,
      amount_captured_minor: 0,
      amount_refunded_minor: 0,
      authentication_id: null,
      authentication_state: "none",
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      visible_at: new Date(now.getTime() + latency + lag).toISOString(),
    };
    this.payments.set(record.provider_reference, record);
    return record;
  }

  private settle(
    record: ProviderPaymentRecord,
    status: "declined" | "failed",
    rawCode: string,
    reason: Extract<AuthorizationResult, { outcome: "declined" }>["normalized_reason"],
    failureClass: Extract<AuthorizationResult, { outcome: "declined" }>["failure_class"],
    latency: number,
  ): AuthorizationResult {
    record.status = status;
    record.raw_code = rawCode;
    record.updated_at = this.now();
    this.emit("authorization.failed", record);
    return {
      outcome: "declined",
      provider_reference: record.provider_reference,
      raw_code: rawCode,
      normalized_reason: reason,
      failure_class: failureClass,
      latency_ms: latency,
    };
  }

  /** Shared idempotent wrapper for capture / void / refund. */
  private lifecycle(
    key: string,
    request: { provider_reference: string },
    apply: (record: ProviderPaymentRecord) => string | null,
  ): LifecycleResult {
    const hash = hashRequest(request);
    const stored = this.operations.get(key);
    if (stored) {
      if (stored.request_hash !== hash) {
        return {
          outcome: "failed",
          provider_reference: null,
          raw_code: "idempotency_conflict",
          latency_ms: 25,
        };
      }
      return stored.true_result as LifecycleResult;
    }
    const record = this.payments.get(request.provider_reference);
    const latency = this.sampleLatency(request.provider_reference, key, 1);
    let result: LifecycleResult;
    if (!record) {
      result = {
        outcome: "failed",
        provider_reference: null,
        raw_code: "resource_missing",
        latency_ms: latency,
      };
    } else {
      const error = apply(record);
      record.updated_at = this.now();
      result = error
        ? {
            outcome: "failed",
            provider_reference: record.provider_reference,
            raw_code: error,
            latency_ms: latency,
          }
        : {
            outcome: "succeeded",
            provider_reference: record.provider_reference,
            raw_code: record.raw_code,
            latency_ms: latency,
          };
    }
    this.operations.set(key, {
      request_hash: hash,
      provider_reference: result.provider_reference,
      true_result: result,
    });
    return result;
  }
}

function scopeOf(request: AuthorizationRequest): RequestScope {
  return {
    issuer_country: request.credential.issuer_country,
    currency: request.currency,
    card_network: request.credential.card_network,
  };
}
