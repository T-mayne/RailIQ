import {
  DuplicateOrderError,
  type ApiKeyRow,
  type AttemptPatch,
  type AttemptRow,
  type CaptureRow,
  type ClaimResult,
  type CredentialRow,
  type OperationRow,
  type PaymentEventRow,
  type PaymentRow,
  type PaymentStore,
  type RoutingDecisionRow,
  type Scope,
  type TransitionInput,
} from "./types.ts";

const clone = <T>(x: T): T => structuredClone(x);
const inScope = (row: Scope, scope: Scope) =>
  row.merchant_id === scope.merchant_id && row.environment === scope.environment;

/**
 * In-memory PaymentStore. Each method body runs synchronously up to its return, so on Node's
 * single thread the compare-and-set sections are atomic — the same guarantee Postgres gives
 * with unique constraints and conditional UPDATEs.
 */
export class MemoryPaymentStore implements PaymentStore {
  private readonly apiKeys = new Map<string, ApiKeyRow>();
  private readonly credentials = new Map<string, CredentialRow & Scope>();
  private readonly operations = new Map<string, OperationRow>();
  private readonly payments = new Map<string, PaymentRow>();
  private readonly orders = new Set<string>();
  private readonly events: PaymentEventRow[] = [];
  private readonly attempts = new Map<string, AttemptRow>();
  private readonly attemptKeys = new Set<string>();
  private readonly captures = new Map<string, CaptureRow>();
  private readonly decisions: RoutingDecisionRow[] = [];

  // ---- seeding helpers (tests/demo) ----
  addApiKey(hash: string, row: ApiKeyRow): void {
    this.apiKeys.set(hash, clone(row));
  }
  addCredential(scope: Scope, row: CredentialRow): void {
    this.credentials.set(`${scope.merchant_id}:${scope.environment}:${row.credential_id}`, {
      ...clone(row),
      ...scope,
    });
  }

  async findApiKeyByHash(hash: string): Promise<ApiKeyRow | null> {
    const k = this.apiKeys.get(hash);
    return k ? clone(k) : null;
  }

  async getCredential(scope: Scope, credentialId: string): Promise<CredentialRow | null> {
    const c = this.credentials.get(`${scope.merchant_id}:${scope.environment}:${credentialId}`);
    if (!c) return null;
    const { merchant_id: _m, environment: _e, ...row } = clone(c);
    return row;
  }

  async claimOperation(op: OperationRow): Promise<ClaimResult> {
    const key = `${op.merchant_id}:${op.environment}:${op.operation_type}:${op.idempotency_key}`;
    const existing = this.operations.get(key);
    if (existing) return { claimed: false, existing: clone(existing) };
    this.operations.set(key, clone(op));
    return { claimed: true };
  }

  async completeOperation(
    operationId: string,
    result: { response_status: number; response_body: unknown; payment_id: string | null },
  ): Promise<void> {
    for (const op of this.operations.values()) {
      if (op.operation_id === operationId) {
        op.status = "completed";
        op.response_status = result.response_status;
        op.response_body = clone(result.response_body);
        op.payment_id = result.payment_id;
        op.completed_at = new Date().toISOString();
        return;
      }
    }
    throw new Error(`Unknown operation ${operationId}`);
  }

  async insertPayment(row: PaymentRow, event: PaymentEventRow): Promise<void> {
    const orderKey = `${row.merchant_id}:${row.environment}:${row.order_id}`;
    if (this.orders.has(orderKey)) throw new DuplicateOrderError(row.order_id);
    if (this.payments.has(row.payment_id)) throw new Error(`Duplicate payment ${row.payment_id}`);
    this.orders.add(orderKey);
    this.payments.set(row.payment_id, clone(row));
    this.events.push(clone(event));
  }

  async getPayment(scope: Scope, paymentId: string): Promise<PaymentRow | null> {
    const p = this.payments.get(paymentId);
    return p && inScope(p, scope) ? clone(p) : null;
  }

  async transitionPayment(
    scope: Scope,
    paymentId: string,
    input: TransitionInput,
  ): Promise<PaymentRow | null> {
    const p = this.payments.get(paymentId);
    if (!p || !inScope(p, scope) || p.status !== input.from) return null;
    Object.assign(p, input.patch ?? {}, { status: input.to, updated_at: input.event.occurred_at });
    this.events.push({
      ...clone(input.event),
      payment_id: paymentId,
      previous_status: input.from,
      new_status: input.to,
    });
    return clone(p);
  }

  async listPaymentEvents(scope: Scope, paymentId: string): Promise<PaymentEventRow[]> {
    if (!(await this.getPayment(scope, paymentId))) return [];
    return this.events.filter((e) => e.payment_id === paymentId).map(clone);
  }

  async insertAttempt(row: AttemptRow): Promise<void> {
    const key = `${row.processor_id}:${row.provider_operation_key}`;
    const indexKey = `${row.payment_id}#${row.attempt_index}`;
    if (this.attempts.has(row.attempt_id) || this.attemptKeys.has(key)) {
      throw new Error(`Duplicate attempt ${row.attempt_id} / ${key}`);
    }
    if (this.attemptKeys.has(indexKey)) throw new Error(`Duplicate attempt index ${indexKey}`);
    this.attemptKeys.add(key).add(indexKey);
    this.attempts.set(row.attempt_id, clone(row));
  }

  async updateAttempt(attemptId: string, patch: AttemptPatch, at: string): Promise<AttemptRow> {
    const a = this.attempts.get(attemptId);
    if (!a) throw new Error(`Unknown attempt ${attemptId}`);
    if (patch.status === "authorized") {
      const other = [...this.attempts.values()].find(
        (x) =>
          x.payment_id === a.payment_id &&
          x.attempt_id !== a.attempt_id &&
          x.status === "authorized",
      );
      if (other) throw new Error(`Payment ${a.payment_id} already has an authorized attempt`);
    }
    Object.assign(a, patch, { updated_at: at });
    return clone(a);
  }

  async listAttempts(scope: Scope, paymentId: string): Promise<AttemptRow[]> {
    if (!(await this.getPayment(scope, paymentId))) return [];
    return [...this.attempts.values()]
      .filter((a) => a.payment_id === paymentId)
      .sort((x, y) => x.attempt_index - y.attempt_index)
      .map(clone);
  }

  async insertRoutingDecision(row: RoutingDecisionRow): Promise<void> {
    if (this.decisions.some((d) => d.decision_id === row.decision_id)) {
      throw new Error(`Duplicate decision ${row.decision_id}`);
    }
    this.decisions.push(clone(row));
  }

  async listRoutingDecisions(scope: Scope, paymentId: string): Promise<RoutingDecisionRow[]> {
    if (!(await this.getPayment(scope, paymentId))) return [];
    return this.decisions.filter((d) => d.payment_id === paymentId).map(clone);
  }

  async insertCapture(row: CaptureRow): Promise<void> {
    if (
      [...this.captures.values()].some(
        (c) => c.provider_operation_key === row.provider_operation_key,
      )
    ) {
      throw new Error(`Duplicate capture key ${row.provider_operation_key}`);
    }
    this.captures.set(row.capture_id, clone(row));
  }

  async updateCapture(
    captureId: string,
    patch: Pick<CaptureRow, "status" | "raw_code">,
    at: string,
  ): Promise<CaptureRow> {
    const c = this.captures.get(captureId);
    if (!c) throw new Error(`Unknown capture ${captureId}`);
    Object.assign(c, patch, { updated_at: at });
    return clone(c);
  }

  /** Test helper: total operations recorded. */
  operationCount(): number {
    return this.operations.size;
  }
}
