import type { Clock } from "../clock.ts";
import type {
  AuthorizationRequest,
  AuthorizationResult,
  NormalizedReason,
  PaymentProcessor,
  ProcessorPaymentStatus,
} from "../processors/contract.ts";

/**
 * RailIQ-side attempt recording (Phase 1 slice of the orchestration layer).
 *
 * This is RailIQ's OWN view of what happened, kept completely separate from the provider's
 * store. The only way RailIQ learns provider state is through the adapter contract
 * (authorize result, status lookup, later webhooks) — never by reading provider internals.
 *
 * Invariants enforced here:
 *  - Operation intent is persisted BEFORE the provider call (engineering rule 4).
 *  - An unknown outcome is never converted into a failure without authoritative evidence.
 *  - A `not_found` status lookup leaves the attempt unknown.
 *
 * Phase 1 uses an in-memory store. The PostgreSQL implementation (milestone M3) keeps the
 * same semantics with unique constraints and short transactions.
 */

export type AttemptStatus =
  | "intent_recorded" // persisted, provider not yet called
  | "authorized"
  | "requires_action"
  | "confirmed_failure"
  | "rejected_not_executed"
  | "unknown";

export interface AttemptEvent {
  at: string;
  type:
    | "intent_recorded"
    | "provider_call_started"
    | "provider_result"
    | "provider_call_threw"
    | "status_verification"
    | "status_resolved";
  previous_status: AttemptStatus | null;
  new_status: AttemptStatus;
  detail: Record<string, unknown>;
}

export interface AttemptRecord {
  attempt_id: string;
  payment_id: string;
  provider_id: string;
  provider_operation_key: string;
  amount_minor: number;
  currency: string;
  status: AttemptStatus;
  provider_reference: string | null;
  raw_code: string | null;
  normalized_reason: NormalizedReason | null;
  failure_class: string | null;
  latency_ms: number | null;
  created_at: string;
  updated_at: string;
  events: AttemptEvent[];
}

export class InMemoryAttemptStore {
  private readonly attempts = new Map<string, AttemptRecord>();
  private readonly byOperationKey = new Map<string, string>();

  insert(record: AttemptRecord): void {
    if (this.attempts.has(record.attempt_id)) {
      throw new Error(`Duplicate attempt_id ${record.attempt_id}`);
    }
    const scopedKey = `${record.provider_id}:${record.provider_operation_key}`;
    if (this.byOperationKey.has(scopedKey)) {
      throw new Error(`Duplicate provider operation key ${scopedKey}`);
    }
    this.attempts.set(record.attempt_id, structuredClone(record));
    this.byOperationKey.set(scopedKey, record.attempt_id);
  }

  get(attemptId: string): AttemptRecord | undefined {
    const r = this.attempts.get(attemptId);
    return r ? structuredClone(r) : undefined;
  }

  update(attemptId: string, mutate: (r: AttemptRecord) => void): AttemptRecord {
    const current = this.attempts.get(attemptId);
    if (!current) throw new Error(`Unknown attempt ${attemptId}`);
    const next = structuredClone(current);
    mutate(next);
    this.attempts.set(attemptId, next);
    return structuredClone(next);
  }

  all(): AttemptRecord[] {
    return [...this.attempts.values()].map((r) => structuredClone(r));
  }
}

function statusFromResult(result: AuthorizationResult): AttemptStatus {
  switch (result.outcome) {
    case "authorized":
      return "authorized";
    case "declined":
      return "confirmed_failure";
    case "requires_action":
      return "requires_action";
    case "rejected":
      return "rejected_not_executed";
    case "unknown":
      return "unknown";
  }
}

export class AttemptRecorder {
  constructor(
    private readonly store: InMemoryAttemptStore,
    private readonly clock: Clock,
  ) {}

  /**
   * Persist intent, call the provider once, persist the result.
   * If the adapter throws, we cannot know whether the provider executed: record `unknown`.
   */
  async submitAuthorization(
    processor: PaymentProcessor,
    request: AuthorizationRequest,
  ): Promise<AttemptRecord> {
    const now = this.clock.now().toISOString();
    this.store.insert({
      attempt_id: request.attempt_id,
      payment_id: request.merchant_reference,
      provider_id: processor.providerId,
      provider_operation_key: request.provider_operation_key,
      amount_minor: request.amount_minor,
      currency: request.currency,
      status: "intent_recorded",
      provider_reference: null,
      raw_code: null,
      normalized_reason: null,
      failure_class: null,
      latency_ms: null,
      created_at: now,
      updated_at: now,
      events: [
        {
          at: now,
          type: "intent_recorded",
          previous_status: null,
          new_status: "intent_recorded",
          detail: { provider_operation_key: request.provider_operation_key },
        },
      ],
    });

    let result: AuthorizationResult;
    try {
      result = await processor.authorize(request);
    } catch (error) {
      return this.store.update(request.attempt_id, (r) => {
        const at = this.clock.now().toISOString();
        r.events.push({
          at,
          type: "provider_call_threw",
          previous_status: r.status,
          new_status: "unknown",
          detail: { error: error instanceof Error ? error.name : "unknown_error" },
        });
        r.status = "unknown";
        r.normalized_reason = "unknown_outcome";
        r.updated_at = at;
      });
    }

    return this.store.update(request.attempt_id, (r) => {
      const at = this.clock.now().toISOString();
      const next = statusFromResult(result);
      r.events.push({
        at,
        type: "provider_result",
        previous_status: r.status,
        new_status: next,
        detail: { outcome: result.outcome, latency_ms: result.latency_ms },
      });
      r.status = next;
      r.latency_ms = result.latency_ms;
      r.provider_reference = result.provider_reference;
      r.raw_code = "raw_code" in result ? result.raw_code : null;
      r.normalized_reason = "normalized_reason" in result ? result.normalized_reason : null;
      r.failure_class = result.outcome === "declined" ? result.failure_class : null;
      r.updated_at = at;
    });
  }

  /**
   * Verify an unknown attempt using the stable provider operation key.
   * Only a definitive provider status resolves it; otherwise it stays unknown.
   */
  async verifyUnknown(processor: PaymentProcessor, attemptId: string): Promise<AttemptRecord> {
    const attempt = this.store.get(attemptId);
    if (!attempt) throw new Error(`Unknown attempt ${attemptId}`);
    if (attempt.status !== "unknown") return attempt;

    let status: ProcessorPaymentStatus;
    try {
      status = await processor.getPaymentStatus(attempt.provider_operation_key);
    } catch {
      status = { lookup: "unavailable", definitive: false };
    }

    return this.store.update(attemptId, (r) => {
      const at = this.clock.now().toISOString();
      const resolved = resolveFromStatus(status);
      r.events.push({
        at,
        type: resolved ? "status_resolved" : "status_verification",
        previous_status: r.status,
        new_status: resolved ?? r.status,
        detail: summarizeStatus(status),
      });
      if (resolved && status.lookup === "ok" && status.found) {
        r.status = resolved;
        r.provider_reference = status.provider_reference;
        r.raw_code = status.raw_code;
        r.normalized_reason = resolved === "authorized" ? "approved" : r.normalized_reason;
      }
      r.updated_at = at;
    });
  }
}

/** Map an authoritative provider status to a RailIQ attempt status, or null if not resolvable. */
export function resolveFromStatus(status: ProcessorPaymentStatus): AttemptStatus | null {
  if (status.lookup !== "ok" || !status.found || !status.definitive) return null;
  switch (status.status) {
    case "authorized":
    case "captured":
    case "voided":
    case "refunded":
    case "partially_refunded":
      // All of these imply an authorization happened at the provider.
      return "authorized";
    case "declined":
    case "failed":
      return "confirmed_failure";
    case "requires_action":
      return "requires_action";
  }
}

function summarizeStatus(status: ProcessorPaymentStatus): Record<string, unknown> {
  if (status.lookup === "unavailable") return { lookup: "unavailable" };
  if (!status.found) return { lookup: "ok", found: false, definitive: false };
  return {
    lookup: "ok",
    found: true,
    status: status.status,
    definitive: status.definitive,
    provider_reference: status.provider_reference,
  };
}
