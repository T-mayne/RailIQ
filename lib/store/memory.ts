import {
  MAX_FACTS,
  outcomeFromEvents,
  toFact,
  type FactQuery,
  type PaymentFact,
} from "../analytics/facts.ts";
import type { ProviderId } from "../payments/types.ts";
import type { RoutingPolicyRow } from "../policies/policy.ts";
import {
  DuplicateOrderError,
  type GuardEventKind,
  type GuardEventRow,
  type UnresolvedRow,
  type BreakerEventRow,
  type HealthWindowRow,
  type ProviderEventPatch,
  type ProviderEventRow,
  type ProviderEventStatus,
  type WebhookRejectionRow,
  type ApiKeyRow,
  type AttemptPatch,
  type AttemptRow,
  type AuditRow,
  type CaptureRow,
  type ClaimResult,
  type CredentialRow,
  type OperationRow,
  type PaymentEventRow,
  type PaymentRow,
  type PaymentStore,
  type RoutingDecisionRow,
  type RunRow,
  type UserRow,
  type Scope,
  type TransitionInput,
} from "./types.ts";

const clone = <T>(x: T): T => structuredClone(x);
const credKey = (scope: Scope, id: string) => `${scope.merchant_id}:${scope.environment}:${id}`;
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
  /** order key -> payment id (a payment that failed without any attempt frees its order, M6). */
  private readonly orders = new Map<string, string>();
  private readonly providerEvents = new Map<string, ProviderEventRow>();
  readonly webhookRejections: WebhookRejectionRow[] = [];
  readonly breakerEvents: BreakerEventRow[] = [];
  readonly healthWindows: HealthWindowRow[] = [];
  private readonly events: PaymentEventRow[] = [];
  private readonly attempts = new Map<string, AttemptRow>();
  private readonly attemptKeys = new Set<string>();
  private readonly captures = new Map<string, CaptureRow>();
  private readonly decisions: RoutingDecisionRow[] = [];
  private readonly policies = new Map<string, RoutingPolicyRow>();
  private readonly unresolved = new Map<string, UnresolvedRow>();
  private readonly guardEvents: GuardEventRow[] = [];
  /** Audit trail (append-only). */
  readonly audit: AuditRow[] = [];

  private opById(id: string): OperationRow | undefined {
    for (const op of this.operations.values()) if (op.operation_id === id) return op;
    return undefined;
  }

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

  async listCredentials(
    scope: Scope,
    q: { status?: CredentialRow["status"]; limit: number },
  ): Promise<CredentialRow[]> {
    return [...this.credentials.values()]
      .filter((c) => inScope(c, scope) && (!q.status || c.status === q.status))
      .sort((a, b) => a.credential_id.localeCompare(b.credential_id))
      .slice(0, q.limit)
      .map((c) => {
        const { merchant_id: _m, environment: _e, ...row } = clone(c);
        return row;
      });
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

  async insertPayment(
    row: PaymentRow,
    event: PaymentEventRow,
    operationId?: string,
  ): Promise<void> {
    const orderKey = `${row.merchant_id}:${row.environment}:${row.order_id}`;
    const prior = this.payments.get(this.orders.get(orderKey) ?? "");
    if (prior && !(prior.status === "failed" && prior.active_attempt_id === null)) {
      throw new DuplicateOrderError(row.order_id);
    }
    if (this.payments.has(row.payment_id)) throw new Error(`Duplicate payment ${row.payment_id}`);
    this.orders.set(orderKey, row.payment_id);
    this.payments.set(row.payment_id, clone(row));
    this.events.push(clone(event));
    if (operationId) {
      const op = this.opById(operationId);
      if (op) op.payment_id = row.payment_id;
    }
  }

  async renewLease(operationId: string, owner: string, until: string): Promise<boolean> {
    const op = this.opById(operationId);
    if (!op || op.status !== "in_progress" || op.lease_owner !== owner) return false;
    op.lease_expires_at = until;
    return true;
  }

  async listExpiredOperations(
    now: string,
    limit: number,
    runId: string | null = null,
  ): Promise<OperationRow[]> {
    return [...this.operations.values()]
      .filter(
        (o) =>
          o.status === "in_progress" &&
          o.lease_expires_at !== null &&
          o.lease_expires_at < now &&
          (o.run_id ?? null) === runId,
      )
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, limit)
      .map(clone);
  }

  async takeOverLease(
    operationId: string,
    owner: string,
    now: string,
    until: string,
  ): Promise<boolean> {
    const op = this.opById(operationId);
    if (
      !op ||
      op.status !== "in_progress" ||
      op.lease_expires_at === null ||
      op.lease_expires_at >= now
    )
      return false;
    op.lease_owner = owner;
    op.lease_expires_at = until;
    return true;
  }

  async releaseOperation(operationId: string): Promise<void> {
    for (const [k, op] of this.operations) {
      if (
        op.operation_id === operationId &&
        op.status === "in_progress" &&
        op.payment_id === null
      ) {
        this.operations.delete(k);
      }
    }
  }

  async insertPolicy(row: RoutingPolicyRow): Promise<void> {
    if (this.policies.has(row.policy_id)) throw new Error(`Duplicate policy ${row.policy_id}`);
    if ([...this.policies.values()].some((p) => inScope(p, row) && p.version === row.version)) {
      throw new Error(`Duplicate policy version ${row.version}`);
    }
    if (row.status === "active" && (await this.getActivePolicy(row)))
      throw new Error("Another policy is already active");
    this.policies.set(row.policy_id, clone(row));
  }

  async getPolicy(scope: Scope, policyId: string): Promise<RoutingPolicyRow | null> {
    const p = this.policies.get(policyId);
    return p && inScope(p, scope) ? clone(p) : null;
  }

  async getActivePolicy(scope: Scope): Promise<RoutingPolicyRow | null> {
    const p = [...this.policies.values()].find((x) => inScope(x, scope) && x.status === "active");
    return p ? clone(p) : null;
  }

  async listPolicies(scope: Scope): Promise<RoutingPolicyRow[]> {
    return [...this.policies.values()]
      .filter((p) => inScope(p, scope))
      .sort((a, b) => a.version - b.version)
      .map(clone);
  }

  async activatePolicy(
    scope: Scope,
    policyId: string,
    actor: string,
    at: string,
  ): Promise<{ archived: string | null }> {
    const target = this.policies.get(policyId);
    if (!target || !inScope(target, scope)) throw new Error(`Unknown policy ${policyId}`);
    if (target.status !== "draft")
      throw new Error(`Only a draft can be activated (${policyId} is ${target.status})`);
    const current = [...this.policies.values()].find(
      (x) => inScope(x, scope) && x.status === "active",
    );
    if (current) Object.assign(current, { status: "archived", archived_at: at });
    Object.assign(target, { status: "active", activated_by: actor, activated_at: at });
    this.audit.push({
      ...scope,
      actor,
      action: "routing_policy.activate",
      entity: policyId,
      previous: { active: current?.policy_id ?? null },
      new: { active: policyId },
      at,
    });
    return { archived: current?.policy_id ?? null };
  }

  async enqueueUnresolved(row: UnresolvedRow): Promise<void> {
    const open = [...this.unresolved.values()].find(
      (u) => u.payment_id === row.payment_id && u.kind === row.kind && u.status === "open",
    );
    if (open) return;
    this.unresolved.set(row.item_id, clone(row));
  }

  async listDueUnresolved(
    now: string,
    limit: number,
    runId: string | null = null,
  ): Promise<UnresolvedRow[]> {
    return [...this.unresolved.values()]
      .filter(
        (u) =>
          u.status === "open" &&
          u.next_check_at <= now &&
          (this.paymentRunId(u.payment_id) ?? null) === runId,
      )
      .sort((a, b) => a.next_check_at.localeCompare(b.next_check_at))
      .slice(0, limit)
      .map(clone);
  }

  async updateUnresolved(
    itemId: string,
    patch: Partial<Pick<UnresolvedRow, "status" | "checks" | "next_check_at" | "resolution">>,
    at: string,
  ): Promise<void> {
    const u = this.unresolved.get(itemId);
    if (!u) throw new Error(`Unknown unresolved item ${itemId}`);
    Object.assign(u, patch, { updated_at: at });
  }

  async resolveUnresolvedFor(
    scope: Scope,
    paymentId: string,
    resolution: string,
    at: string,
  ): Promise<void> {
    for (const u of this.unresolved.values()) {
      if (inScope(u, scope) && u.payment_id === paymentId && u.status === "open") {
        Object.assign(u, { status: "resolved", resolution, updated_at: at });
      }
    }
  }

  async listUnresolved(scope: Scope): Promise<UnresolvedRow[]> {
    return [...this.unresolved.values()].filter((u) => inScope(u, scope)).map(clone);
  }

  async recordGuardEvent(row: GuardEventRow): Promise<void> {
    this.guardEvents.push(clone(row));
  }

  async countGuardEvents(scope: Scope): Promise<Record<GuardEventKind, number>> {
    const out: Record<GuardEventKind, number> = {
      idempotent_replay: 0,
      idempotency_in_progress: 0,
      idempotency_conflict: 0,
      duplicate_order: 0,
      failover_blocked_unknown: 0,
      stale_transition_rejected: 0,
    };
    for (const g of this.guardEvents) if (inScope(g, scope)) out[g.kind]++;
    return out;
  }

  async countActualDuplicates(
    scope: Scope,
  ): Promise<{ payments_multi_authorized: number; orders_multi_payment: number }> {
    const auth = new Map<string, number>();
    for (const a of this.attempts.values()) {
      const p = this.payments.get(a.payment_id);
      if (a.status === "authorized" && p && inScope(p, scope))
        auth.set(a.payment_id, (auth.get(a.payment_id) ?? 0) + 1);
    }
    const orders = new Map<string, number>();
    for (const p of this.payments.values())
      if (inScope(p, scope) && !(p.status === "failed" && p.active_attempt_id === null))
        orders.set(p.order_id, (orders.get(p.order_id) ?? 0) + 1);
    return {
      payments_multi_authorized: [...auth.values()].filter((n) => n > 1).length,
      orders_multi_payment: [...orders.values()].filter((n) => n > 1).length,
    };
  }

  async appendAudit(row: AuditRow): Promise<void> {
    this.audit.push(clone(row));
  }

  async listAudit(scope: Scope, limit: number): Promise<AuditRow[]> {
    return this.audit
      .filter((a) => inScope(a, scope))
      .map((a, i) => ({ a, i }))
      .sort((x, y) => y.a.at.localeCompare(x.a.at) || y.i - x.i)
      .slice(0, limit)
      .map(({ a }) => clone(a));
  }

  private paymentRunId(paymentId: string): string | null {
    return this.payments.get(paymentId)?.run_id ?? null;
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

  async findAttemptByProviderKey(
    key: string,
  ): Promise<{ attempt: AttemptRow; scope: Scope } | null> {
    for (const a of this.attempts.values()) {
      if (a.provider_operation_key !== key) continue;
      const p = this.payments.get(a.payment_id)!;
      return {
        attempt: clone(a),
        scope: { merchant_id: p.merchant_id, environment: p.environment },
      };
    }
    return null;
  }

  async insertProviderEvent(
    row: ProviderEventRow,
  ): Promise<{ inserted: boolean; row: ProviderEventRow }> {
    const k = `${row.provider_id}:${row.event_id}`;
    const existing = this.providerEvents.get(k);
    if (existing) {
      existing.delivery_count += 1;
      return { inserted: false, row: clone(existing) };
    }
    this.providerEvents.set(k, clone(row));
    return { inserted: true, row: clone(row) };
  }

  async getProviderEvent(provider: ProviderId, eventId: string): Promise<ProviderEventRow | null> {
    const e = this.providerEvents.get(`${provider}:${eventId}`);
    return e ? clone(e) : null;
  }

  async updateProviderEvent(
    provider: ProviderId,
    eventId: string,
    patch: ProviderEventPatch,
  ): Promise<void> {
    const e = this.providerEvents.get(`${provider}:${eventId}`);
    if (!e) throw new Error(`Unknown provider event ${provider}:${eventId}`);
    Object.assign(e, clone(patch));
  }

  async listProviderEvents(filter: {
    statuses?: ProviderEventStatus[];
    payment_id?: string;
    limit: number;
  }): Promise<ProviderEventRow[]> {
    return [...this.providerEvents.values()]
      .filter((e) => !filter.statuses || filter.statuses.includes(e.processing_status))
      .filter((e) => !filter.payment_id || e.payment_id === filter.payment_id)
      .sort(
        (a, b) =>
          a.received_at.localeCompare(b.received_at) || a.event_id.localeCompare(b.event_id),
      )
      .slice(0, filter.limit)
      .map(clone);
  }

  async listDueProviderEvents(now: string, limit: number): Promise<ProviderEventRow[]> {
    return [...this.providerEvents.values()]
      .filter(
        (e) =>
          (e.processing_status === "received" || e.processing_status === "failed") &&
          (e.next_attempt_at === null || e.next_attempt_at <= now),
      )
      .sort(
        (a, b) =>
          a.received_at.localeCompare(b.received_at) || a.event_id.localeCompare(b.event_id),
      )
      .slice(0, limit)
      .map(clone);
  }

  async maxProcessedSequence(provider: ProviderId, reference: string): Promise<number> {
    let max = 0;
    for (const e of this.providerEvents.values())
      if (
        e.provider_id === provider &&
        e.provider_reference === reference &&
        ["applied", "ignored_already_applied", "conflict"].includes(e.processing_status)
      )
        max = Math.max(max, e.sequence);
    return max;
  }

  async recordWebhookRejection(row: WebhookRejectionRow): Promise<void> {
    this.webhookRejections.push(clone(row));
  }

  async countWebhookRejections(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const r of this.webhookRejections) out[r.reason] = (out[r.reason] ?? 0) + 1;
    return out;
  }

  async insertBreakerEvents(rows: BreakerEventRow[]): Promise<void> {
    this.breakerEvents.push(...rows.map(clone));
  }

  async listBreakerEvents(limit: number, runId?: string | null): Promise<BreakerEventRow[]> {
    return [...this.breakerEvents]
      .filter((e) => runId === undefined || (e.run_id ?? null) === runId)
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
      .slice(0, limit)
      .map(clone);
  }

  async insertHealthWindows(rows: HealthWindowRow[]): Promise<void> {
    this.healthWindows.push(...rows.map(clone));
  }

  // ---------------------------------------------------------------- M7 analytics / runs / users
  private readonly runs = new Map<string, RunRow>();
  private readonly users = new Map<string, UserRow>();

  async listPaymentFacts(scope: Scope, q: FactQuery): Promise<PaymentFact[]> {
    const limit = Math.min(q.limit ?? MAX_FACTS, MAX_FACTS);
    const pays = [...this.payments.values()]
      .filter((p) => inScope(p, scope))
      .filter((p) => (!q.from || p.created_at >= q.from) && (!q.to || p.created_at < q.to))
      .filter((p) => !q.run_id || p.run_id === q.run_id)
      .sort(
        (a, b) =>
          a.created_at.localeCompare(b.created_at) || a.payment_id.localeCompare(b.payment_id),
      );
    if (pays.length > limit)
      throw new Error(`fact query exceeds ${limit} payments; narrow the period`);
    const atts = new Map<string, AttemptRow[]>();
    for (const a of this.attempts.values()) {
      const l = atts.get(a.payment_id);
      if (l) l.push(a);
      else atts.set(a.payment_id, [a]);
    }
    const evs = new Map<string, PaymentEventRow[]>();
    for (const e of this.events) {
      const l = evs.get(e.payment_id);
      if (l) l.push(e);
      else evs.set(e.payment_id, [e]);
    }
    return pays.map((p) => {
      const cred = this.credentials.get(credKey(scope, p.credential_id));
      const firstDecision = this.decisions.find(
        (d) => d.payment_id === p.payment_id && d.attempt_context === "first_attempt",
      );
      const events = evs.get(p.payment_id) ?? [];
      return toFact(
        p,
        cred,
        firstDecision?.strategy ?? null,
        atts.get(p.payment_id) ?? [],
        outcomeFromEvents(events),
      );
    });
  }

  async listCaptures(scope: Scope, paymentId: string): Promise<CaptureRow[]> {
    const p = this.payments.get(paymentId);
    if (!p || !inScope(p, scope)) return [];
    return [...this.captures.values()]
      .filter((c) => c.payment_id === paymentId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map(clone);
  }

  async listOperationsForPayment(scope: Scope, paymentId: string): Promise<OperationRow[]> {
    return [...this.operations.values()]
      .filter((o) => o.payment_id === paymentId && inScope(o, scope))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map(clone);
  }

  async insertRun(row: RunRow): Promise<void> {
    if (this.runs.has(row.run_id)) throw new Error(`run ${row.run_id} exists`);
    this.runs.set(row.run_id, clone(row));
  }

  async completeRun(runId: string, manifest: Record<string, unknown>, at: string): Promise<void> {
    const r = this.runs.get(runId);
    if (!r) throw new Error(`no run ${runId}`);
    if (r.completed_at) throw new Error("run identity is immutable");
    r.manifest = clone(manifest);
    r.completed_at = at;
  }

  async listRuns(scope: Scope): Promise<RunRow[]> {
    return [...this.runs.values()]
      .filter((r) => inScope(r, scope))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(clone);
  }

  async getRun(scope: Scope, runId: string): Promise<RunRow | null> {
    const r = this.runs.get(runId);
    return r && inScope(r, scope) ? clone(r) : null;
  }

  async insertUser(row: UserRow): Promise<void> {
    this.users.set(row.user_id, clone(row));
  }

  async getUser(userId: string): Promise<UserRow | null> {
    const u = this.users.get(userId);
    return u ? clone(u) : null;
  }

  async listUsers(scope: Scope): Promise<UserRow[]> {
    return [...this.users.values()].filter((u) => inScope(u, scope)).map(clone);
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
