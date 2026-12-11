import postgres from "postgres";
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
  type ExperimentArmRow,
  type ExperimentRow,
} from "./types.ts";
import { MAX_FACTS, toFact, type FactQuery, type PaymentFact } from "../analytics/facts.ts";

type Sql = postgres.Sql;
type Row = Record<string, unknown>;

/** bigint columns arrive as strings; amounts are ≤ 10^12 so they fit a JS number exactly. */
const num = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`Unsafe integer from database: ${String(v)}`);
  return n;
};
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));

function toPayment(r: Row): PaymentRow {
  return {
    payment_id: r.payment_id as string,
    merchant_id: r.merchant_id as string,
    environment: r.environment as PaymentRow["environment"],
    order_id: r.order_id as string,
    credential_id: r.credential_id as string,
    amount_minor: num(r.amount_minor),
    currency: r.currency as PaymentRow["currency"],
    capture_method: r.capture_method as "manual",
    status: r.status as PaymentRow["status"],
    processor_id: (r.processor_id as PaymentRow["processor_id"]) ?? null,
    active_attempt_id: (r.active_attempt_id as string | null) ?? null,
    failure_reason: (r.failure_reason as string | null) ?? null,
    amount_captured_minor: num(r.amount_captured_minor),
    policy_version: r.policy_version as string,
    run_id: (r.run_id as string | null) ?? null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

function toExperiment(r: Row): ExperimentRow {
  return {
    experiment_id: r.experiment_id as string,
    merchant_id: r.merchant_id as string,
    environment: r.environment as ExperimentRow["environment"],
    experiment_key: r.experiment_key as string,
    kind: r.kind as ExperimentRow["kind"],
    title: r.title as string,
    definition: r.definition as Record<string, unknown>,
    definition_sha256: r.definition_sha256 as string,
    status: r.status as ExperimentRow["status"],
    manifest: r.manifest as Record<string, unknown>,
    comparisons: r.comparisons as unknown[],
    error: (r.error as string | null) ?? null,
    created_by: r.created_by as string,
    created_at: iso(r.created_at),
    completed_at: r.completed_at ? iso(r.completed_at) : null,
  };
}

function toRun(r: Row): RunRow {
  return {
    run_id: r.run_id as string,
    merchant_id: r.merchant_id as string,
    environment: r.environment as RunRow["environment"],
    kind: r.kind as RunRow["kind"],
    label: r.label as string,
    scenario: (r.scenario as string | null) ?? null,
    seed: (r.seed as string | null) ?? null,
    manifest: (r.manifest as Record<string, unknown>) ?? {},
    created_at: iso(r.created_at),
    completed_at: r.completed_at ? iso(r.completed_at) : null,
  };
}

function toUser(r: Row): UserRow {
  return {
    user_id: r.user_id as string,
    merchant_id: r.merchant_id as string,
    environment: r.environment as UserRow["environment"],
    display_name: r.display_name as string,
    role: r.role as UserRow["role"],
    created_at: iso(r.created_at),
    disabled_at: r.disabled_at ? iso(r.disabled_at) : null,
  };
}

function toAttempt(r: Row): AttemptRow {
  return {
    attempt_id: r.attempt_id as string,
    payment_id: r.payment_id as string,
    attempt_index: num(r.attempt_index),
    processor_id: r.processor_id as AttemptRow["processor_id"],
    account_id: r.account_id as string,
    provider_operation_key: r.provider_operation_key as string,
    provider_reference: (r.provider_reference as string | null) ?? null,
    status: r.status as AttemptRow["status"],
    raw_code: (r.raw_code as string | null) ?? null,
    normalized_reason: (r.normalized_reason as AttemptRow["normalized_reason"]) ?? null,
    failure_class: (r.failure_class as string | null) ?? null,
    latency_ms: r.latency_ms == null ? null : num(r.latency_ms),
    estimated_fee_minor: num(r.estimated_fee_minor),
    fee_currency: r.fee_currency as AttemptRow["fee_currency"],
    fee_breakdown: r.fee_breakdown,
    pricing_version: r.pricing_version as string,
    actual_fee_minor: r.actual_fee_minor == null ? null : num(r.actual_fee_minor),
    attempt_context: r.attempt_context as AttemptRow["attempt_context"],
    authentication_id: (r.authentication_id as string | null) ?? null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

function toProviderEvent(r: Row): ProviderEventRow {
  return {
    provider_id: r.provider_id as ProviderId,
    event_id: r.event_id as string,
    event_type: r.event_type as string,
    provider_reference: r.provider_reference as string,
    provider_operation_key: r.provider_operation_key as string,
    sequence: num(r.sequence),
    payload: r.payload as Record<string, unknown>,
    received_at: iso(r.received_at),
    signature_timestamp: iso(r.signature_timestamp),
    delivery_count: num(r.delivery_count),
    merchant_id: (r.merchant_id as string | null) ?? null,
    environment: (r.environment as string | null) ?? null,
    payment_id: (r.payment_id as string | null) ?? null,
    attempt_id: (r.attempt_id as string | null) ?? null,
    processing_status: r.processing_status as ProviderEventStatus,
    processing_attempts: num(r.processing_attempts),
    next_attempt_at: r.next_attempt_at == null ? null : iso(r.next_attempt_at),
    last_error: (r.last_error as string | null) ?? null,
    detail: r.detail as Record<string, unknown>,
    processed_at: r.processed_at == null ? null : iso(r.processed_at),
  };
}

function toDecision(r: Row): RoutingDecisionRow {
  return {
    decision_id: r.decision_id as string,
    payment_id: r.payment_id as string,
    attempt_id: (r.attempt_id as string | null) ?? null,
    strategy: r.strategy as string,
    policy_version: r.policy_version as string,
    registry_version: r.registry_version as string,
    pricing_book: r.pricing_book as string,
    model_version: r.model_version as string,
    fx_snapshot_id: r.fx_snapshot_id as string,
    selected_processor: (r.selected_processor as RoutingDecisionRow["selected_processor"]) ?? null,
    tie_break_rule: r.tie_break_rule as string,
    selection_propensity: Number(r.selection_propensity),
    candidates: r.candidates,
    excluded: r.excluded,
    attempt_context: r.attempt_context as RoutingDecisionRow["attempt_context"],
    retry: r.retry ?? null,
    health: r.health ?? null,
    created_at: iso(r.created_at),
  };
}

function toOperation(r: Row): OperationRow {
  return {
    operation_id: r.operation_id as string,
    merchant_id: r.merchant_id as string,
    environment: r.environment as OperationRow["environment"],
    operation_type: r.operation_type as OperationRow["operation_type"],
    idempotency_key: r.idempotency_key as string,
    request_hash: r.request_hash as string,
    status: r.status as OperationRow["status"],
    payment_id: (r.payment_id as string | null) ?? null,
    response_status: r.response_status == null ? null : num(r.response_status),
    response_body: r.response_body ?? null,
    lease_owner: (r.lease_owner as string | null) ?? null,
    lease_expires_at: isoOrNull(r.lease_expires_at),
    created_at: iso(r.created_at),
    completed_at: isoOrNull(r.completed_at),
    run_id: (r.run_id as string | null) ?? null,
  };
}

function toCapture(r: Row): CaptureRow {
  return {
    capture_id: r.capture_id as string,
    payment_id: r.payment_id as string,
    attempt_id: r.attempt_id as string,
    provider_operation_key: r.provider_operation_key as string,
    amount_minor: num(r.amount_minor),
    currency: r.currency as CaptureRow["currency"],
    status: r.status as CaptureRow["status"],
    raw_code: (r.raw_code as string | null) ?? null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

function toPolicy(r: Row): RoutingPolicyRow {
  return {
    policy_id: r.policy_id as string,
    merchant_id: r.merchant_id as string,
    environment: r.environment as RoutingPolicyRow["environment"],
    version: num(r.version),
    status: r.status as RoutingPolicyRow["status"],
    strategy: r.strategy as RoutingPolicyRow["strategy"],
    margin_bps: num(r.margin_bps),
    allowed_processors: r.allowed_processors as RoutingPolicyRow["allowed_processors"],
    processor_rules: r.processor_rules as RoutingPolicyRow["processor_rules"],
    retry_budget: num(r.retry_budget) as 0 | 1,
    notes: (r.notes as string | null) ?? null,
    based_on: (r.based_on as string | null) ?? null,
    created_by: r.created_by as string,
    created_at: iso(r.created_at),
    activated_by: (r.activated_by as string | null) ?? null,
    activated_at: isoOrNull(r.activated_at),
    archived_at: isoOrNull(r.archived_at),
  };
}

function toUnresolved(r: Row): UnresolvedRow {
  return {
    item_id: r.item_id as string,
    merchant_id: r.merchant_id as string,
    environment: r.environment as UnresolvedRow["environment"],
    payment_id: r.payment_id as string,
    kind: r.kind as UnresolvedRow["kind"],
    reason: r.reason as string,
    status: r.status as UnresolvedRow["status"],
    checks: num(r.checks),
    max_checks: num(r.max_checks),
    next_check_at: iso(r.next_check_at),
    resolution: (r.resolution as string | null) ?? null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

const isUniqueViolation = (e: unknown, constraint?: string) =>
  e instanceof postgres.PostgresError &&
  e.code === "23505" &&
  (constraint === undefined || e.constraint_name === constraint);

/**
 * PostgreSQL PaymentStore. Each method is one short statement or transaction; nothing is held
 * open across a provider call. Atomicity comes from unique constraints (idempotency, order,
 * provider operation key, one authorized attempt) and conditional UPDATE ... WHERE status = $from.
 */
export class PostgresPaymentStore implements PaymentStore {
  constructor(private readonly sql: Sql) {}

  static connect(url: string, opts: { max?: number } = {}): PostgresPaymentStore {
    return new PostgresPaymentStore(
      postgres(url, { max: opts.max ?? 10, onnotice: () => {}, prepare: true }),
    );
  }

  async close(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }

  async findApiKeyByHash(hash: string): Promise<ApiKeyRow | null> {
    const [r] = await this.sql`
      select key_id, merchant_id, environment, prefix from api_keys
      where hashed_key = ${hash} and revoked_at is null`;
    return r ? (r as unknown as ApiKeyRow) : null;
  }

  async getCredential(scope: Scope, credentialId: string): Promise<CredentialRow | null> {
    const [r] = await this.sql`
      select credential_id, customer_id, issuer_id, issuer_country, card_network, funding_type, token_type,
             token_provider, status, compatible_providers, supports_authentication
      from credentials
      where credential_id = ${credentialId}
        and merchant_id = ${scope.merchant_id} and environment = ${scope.environment}`;
    return r ? (r as unknown as CredentialRow) : null;
  }

  async listCredentials(
    scope: Scope,
    q: { status?: CredentialRow["status"]; limit: number },
  ): Promise<CredentialRow[]> {
    const rows = await this.sql`
      select credential_id, customer_id, issuer_id, issuer_country, card_network, funding_type, token_type,
             token_provider, status, compatible_providers, supports_authentication
      from credentials
      where merchant_id = ${scope.merchant_id} and environment = ${scope.environment}
        and (${q.status ?? null}::text is null or status = ${q.status ?? null})
      order by credential_id limit ${q.limit}`;
    return rows as unknown as CredentialRow[];
  }

  async claimOperation(op: OperationRow): Promise<ClaimResult> {
    const inserted = await this.sql`
      insert into operations (operation_id, merchant_id, environment, operation_type,
        idempotency_key, request_hash, status, lease_owner, lease_expires_at, created_at, run_id)
      values (${op.operation_id}, ${op.merchant_id}, ${op.environment}, ${op.operation_type},
        ${op.idempotency_key}, ${op.request_hash}, 'in_progress', ${op.lease_owner},
        ${op.lease_expires_at}, ${op.created_at}, ${op.run_id ?? null})
      on conflict (merchant_id, environment, operation_type, idempotency_key) do nothing
      returning operation_id`;
    if (inserted.length === 1) return { claimed: true };
    const [r] = await this.sql`
      select * from operations
      where merchant_id = ${op.merchant_id} and environment = ${op.environment}
        and operation_type = ${op.operation_type} and idempotency_key = ${op.idempotency_key}`;
    if (!r) throw new Error("operation conflict without existing row");
    return { claimed: false, existing: toOperation(r) };
  }

  async completeOperation(
    operationId: string,
    result: { response_status: number; response_body: unknown; payment_id: string | null },
  ): Promise<void> {
    const rows = await this.sql`
      update operations set status = 'completed', response_status = ${result.response_status},
        response_body = ${this.sql.json(result.response_body as postgres.JSONValue)},
        payment_id = ${result.payment_id}, completed_at = now()
      where operation_id = ${operationId} and status = 'in_progress'
      returning operation_id`;
    if (rows.length !== 1) throw new Error(`Operation ${operationId} not in progress`);
  }

  async insertPayment(
    row: PaymentRow,
    event: PaymentEventRow,
    operationId?: string,
  ): Promise<void> {
    try {
      await this.sql.begin(async (tx) => {
        await tx`
          insert into payments (payment_id, merchant_id, environment, order_id, credential_id,
            amount_minor, currency, capture_method, status, processor_id, active_attempt_id,
            failure_reason, amount_captured_minor, policy_version, run_id, created_at, updated_at)
          values (${row.payment_id}, ${row.merchant_id}, ${row.environment}, ${row.order_id},
            ${row.credential_id}, ${row.amount_minor}, ${row.currency}, ${row.capture_method},
            ${row.status}, ${row.processor_id}, ${row.active_attempt_id}, ${row.failure_reason},
            ${row.amount_captured_minor}, ${row.policy_version}, ${row.run_id ?? null},
            ${row.created_at}, ${row.updated_at})`;
        await this.insertEvent(tx, event);
        if (operationId) {
          await tx`update operations set payment_id = ${row.payment_id}
            where operation_id = ${operationId} and status = 'in_progress'`;
        }
      });
    } catch (e) {
      if (isUniqueViolation(e, "payments_order_executed_idx")) {
        throw new DuplicateOrderError(row.order_id);
      }
      throw e;
    }
  }

  private async insertEvent(tx: postgres.TransactionSql | Sql, e: PaymentEventRow) {
    await tx`
      insert into payment_events (event_id, payment_id, type, previous_status, new_status, source,
        correlation_id, detail, occurred_at)
      values (${e.event_id}, ${e.payment_id}, ${e.type}, ${e.previous_status}, ${e.new_status},
        ${e.source}, ${e.correlation_id}, ${this.sql.json(e.detail as postgres.JSONValue)}, ${e.occurred_at})`;
  }

  async getPayment(scope: Scope, paymentId: string): Promise<PaymentRow | null> {
    const [r] = await this.sql`
      select * from payments where payment_id = ${paymentId}
        and merchant_id = ${scope.merchant_id} and environment = ${scope.environment}`;
    return r ? toPayment(r) : null;
  }

  async transitionPayment(
    scope: Scope,
    paymentId: string,
    input: TransitionInput,
  ): Promise<PaymentRow | null> {
    const patch = input.patch ?? {};
    return this.sql.begin(async (tx) => {
      const [r] = await tx`
        update payments set
          status = ${input.to},
          updated_at = ${input.event.occurred_at},
          processor_id = ${"processor_id" in patch ? (patch.processor_id ?? null) : tx`processor_id`},
          active_attempt_id = ${"active_attempt_id" in patch ? (patch.active_attempt_id ?? null) : tx`active_attempt_id`},
          failure_reason = ${"failure_reason" in patch ? (patch.failure_reason ?? null) : tx`failure_reason`},
          amount_captured_minor = ${"amount_captured_minor" in patch ? (patch.amount_captured_minor ?? 0) : tx`amount_captured_minor`}
        where payment_id = ${paymentId} and status = ${input.from}
          and merchant_id = ${scope.merchant_id} and environment = ${scope.environment}
        returning *`;
      if (!r) return null;
      await this.insertEvent(tx, {
        ...input.event,
        payment_id: paymentId,
        previous_status: input.from,
        new_status: input.to,
      });
      return toPayment(r);
    });
  }

  async listPaymentEvents(scope: Scope, paymentId: string): Promise<PaymentEventRow[]> {
    const rows = await this.sql`
      select e.* from payment_events e join payments p using (payment_id)
      where e.payment_id = ${paymentId}
        and p.merchant_id = ${scope.merchant_id} and p.environment = ${scope.environment}
      order by e.seq`;
    return rows.map((r) => ({
      event_id: r.event_id,
      payment_id: r.payment_id,
      type: r.type,
      previous_status: r.previous_status ?? null,
      new_status: r.new_status,
      source: r.source,
      correlation_id: r.correlation_id ?? null,
      detail: r.detail ?? {},
      occurred_at: iso(r.occurred_at),
    }));
  }

  async insertAttempt(row: AttemptRow): Promise<void> {
    await this.sql`
      insert into payment_attempts (attempt_id, payment_id, attempt_index, processor_id,
        provider_operation_key, provider_reference, status, raw_code, normalized_reason,
        failure_class, latency_ms, account_id, estimated_fee_minor, fee_currency, fee_breakdown,
        pricing_version, actual_fee_minor, attempt_context, authentication_id, created_at, updated_at)
      values (${row.attempt_id}, ${row.payment_id}, ${row.attempt_index}, ${row.processor_id},
        ${row.provider_operation_key}, ${row.provider_reference}, ${row.status}, ${row.raw_code},
        ${row.normalized_reason}, ${row.failure_class}, ${row.latency_ms}, ${row.account_id},
        ${row.estimated_fee_minor}, ${row.fee_currency}, ${this.sql.json(row.fee_breakdown as postgres.JSONValue)},
        ${row.pricing_version}, ${row.actual_fee_minor}, ${row.attempt_context},
        ${row.authentication_id}, ${row.created_at}, ${row.updated_at})`;
  }

  async insertRoutingDecision(row: RoutingDecisionRow): Promise<void> {
    await this.sql`
      insert into routing_decisions (decision_id, payment_id, attempt_id, strategy, policy_version,
        registry_version, pricing_book, model_version, fx_snapshot_id, selected_processor,
        tie_break_rule, selection_propensity, candidates, excluded, attempt_context, retry, health,
        created_at)
      values (${row.decision_id}, ${row.payment_id}, ${row.attempt_id}, ${row.strategy},
        ${row.policy_version}, ${row.registry_version}, ${row.pricing_book}, ${row.model_version},
        ${row.fx_snapshot_id}, ${row.selected_processor}, ${row.tie_break_rule},
        ${row.selection_propensity}, ${this.sql.json(row.candidates as postgres.JSONValue)},
        ${this.sql.json(row.excluded as postgres.JSONValue)}, ${row.attempt_context},
        ${row.retry === null ? null : this.sql.json(row.retry as postgres.JSONValue)},
        ${row.health == null ? null : this.sql.json(row.health as postgres.JSONValue)}, ${row.created_at})`;
  }

  async listRoutingDecisions(scope: Scope, paymentId: string): Promise<RoutingDecisionRow[]> {
    const rows = await this.sql`
      select d.* from routing_decisions d join payments p using (payment_id)
      where d.payment_id = ${paymentId}
        and p.merchant_id = ${scope.merchant_id} and p.environment = ${scope.environment}
      order by d.created_at, d.decision_id`;
    return rows.map(toDecision);
  }

  async updateAttempt(attemptId: string, patch: AttemptPatch, at: string): Promise<AttemptRow> {
    const keys = Object.keys(patch) as (keyof AttemptPatch)[];
    const values: Record<string, unknown> = { ...patch, updated_at: at };
    const [r] = await this.sql`
      update payment_attempts set ${this.sql(values as Record<string, postgres.ParameterOrJSON<never>>, [...keys, "updated_at"])}
      where attempt_id = ${attemptId} returning *`;
    if (!r) throw new Error(`Unknown attempt ${attemptId}`);
    return toAttempt(r);
  }

  async listAttempts(scope: Scope, paymentId: string): Promise<AttemptRow[]> {
    const rows = await this.sql`
      select a.* from payment_attempts a join payments p using (payment_id)
      where a.payment_id = ${paymentId}
        and p.merchant_id = ${scope.merchant_id} and p.environment = ${scope.environment}
      order by a.attempt_index`;
    return rows.map(toAttempt);
  }

  async renewLease(operationId: string, owner: string, until: string): Promise<boolean> {
    const r = await this.sql`update operations set lease_expires_at = ${until}
      where operation_id = ${operationId} and status = 'in_progress' and lease_owner = ${owner}
      returning operation_id`;
    return r.length === 1;
  }

  async listExpiredOperations(
    now: string,
    limit: number,
    runId: string | null = null,
  ): Promise<OperationRow[]> {
    const rows = await this.sql`select * from operations
      where status = 'in_progress' and lease_expires_at < ${now}
        and run_id is not distinct from ${runId}
      order by created_at limit ${limit}`;
    return rows.map(toOperation);
  }

  async takeOverLease(
    operationId: string,
    owner: string,
    now: string,
    until: string,
  ): Promise<boolean> {
    const r = await this
      .sql`update operations set lease_owner = ${owner}, lease_expires_at = ${until}
      where operation_id = ${operationId} and status = 'in_progress' and lease_expires_at < ${now}
      returning operation_id`;
    return r.length === 1;
  }

  async releaseOperation(operationId: string): Promise<void> {
    await this.sql`delete from operations
      where operation_id = ${operationId} and status = 'in_progress' and payment_id is null`;
  }

  async insertPolicy(row: RoutingPolicyRow): Promise<void> {
    await this
      .sql`insert into routing_policies (policy_id, merchant_id, environment, version, status,
        strategy, margin_bps, allowed_processors, processor_rules, retry_budget, notes, based_on,
        created_by, created_at, activated_by, activated_at, archived_at)
      values (${row.policy_id}, ${row.merchant_id}, ${row.environment}, ${row.version}, ${row.status},
        ${row.strategy}, ${row.margin_bps}, ${row.allowed_processors},
        ${this.sql.json(row.processor_rules as unknown as postgres.JSONValue)}, ${row.retry_budget},
        ${row.notes}, ${row.based_on}, ${row.created_by}, ${row.created_at}, ${row.activated_by},
        ${row.activated_at}, ${row.archived_at})`;
  }

  async getPolicy(scope: Scope, policyId: string): Promise<RoutingPolicyRow | null> {
    const [r] = await this.sql`select * from routing_policies where policy_id = ${policyId}
      and merchant_id = ${scope.merchant_id} and environment = ${scope.environment}`;
    return r ? toPolicy(r) : null;
  }

  async getActivePolicy(scope: Scope): Promise<RoutingPolicyRow | null> {
    const [r] = await this.sql`select * from routing_policies where status = 'active'
      and merchant_id = ${scope.merchant_id} and environment = ${scope.environment}`;
    return r ? toPolicy(r) : null;
  }

  async listPolicies(scope: Scope): Promise<RoutingPolicyRow[]> {
    const rows = await this.sql`select * from routing_policies
      where merchant_id = ${scope.merchant_id} and environment = ${scope.environment} order by version`;
    return rows.map(toPolicy);
  }

  async activatePolicy(
    scope: Scope,
    policyId: string,
    actor: string,
    at: string,
  ): Promise<{ archived: string | null }> {
    return this.sql.begin(async (tx) => {
      const [target] = await tx`select * from routing_policies where policy_id = ${policyId}
        and merchant_id = ${scope.merchant_id} and environment = ${scope.environment} for update`;
      if (!target) throw new Error(`Unknown policy ${policyId}`);
      if (target.status !== "draft")
        throw new Error(`Only a draft can be activated (${policyId} is ${String(target.status)})`);
      const archived = await tx`update routing_policies set status = 'archived', archived_at = ${at}
        where merchant_id = ${scope.merchant_id} and environment = ${scope.environment}
          and status = 'active' returning policy_id`;
      await tx`update routing_policies set status = 'active', activated_by = ${actor}, activated_at = ${at}
        where policy_id = ${policyId}`;
      const previous = (archived[0]?.policy_id as string | undefined) ?? null;
      await tx`insert into audit_logs (actor, action, entity, previous, new, at, merchant_id, environment)
        values (${actor}, 'routing_policy.activate', ${policyId},
          ${tx.json({ active: previous })}, ${tx.json({ active: policyId })}, ${at},
          ${scope.merchant_id}, ${scope.environment})`;
      return { archived: previous };
    });
  }

  async appendAudit(row: AuditRow): Promise<void> {
    await this
      .sql`insert into audit_logs (actor, action, entity, previous, new, at, merchant_id, environment)
      values (${row.actor}, ${row.action}, ${row.entity},
        ${this.sql.json((row.previous ?? null) as postgres.JSONValue)},
        ${this.sql.json((row.new ?? null) as postgres.JSONValue)}, ${row.at},
        ${row.merchant_id}, ${row.environment})`;
  }

  async listAudit(scope: Scope, limit: number): Promise<AuditRow[]> {
    const rows = await this.sql`select * from audit_logs
      where merchant_id = ${scope.merchant_id} and environment = ${scope.environment}
      order by at desc, audit_id desc limit ${limit}`;
    return rows.map((r) => ({
      merchant_id: r.merchant_id as string,
      environment: r.environment as Scope["environment"],
      actor: r.actor as string,
      action: r.action as string,
      entity: r.entity as string,
      previous: r.previous ?? null,
      new: r.new ?? null,
      at: iso(r.at),
    }));
  }

  async enqueueUnresolved(row: UnresolvedRow): Promise<void> {
    await this
      .sql`insert into unresolved_operations (item_id, merchant_id, environment, payment_id, kind,
        reason, status, checks, max_checks, next_check_at, resolution, created_at, updated_at)
      values (${row.item_id}, ${row.merchant_id}, ${row.environment}, ${row.payment_id}, ${row.kind},
        ${row.reason}, ${row.status}, ${row.checks}, ${row.max_checks}, ${row.next_check_at},
        ${row.resolution}, ${row.created_at}, ${row.updated_at})
      on conflict (payment_id, kind) where status = 'open' do nothing`;
  }

  async listDueUnresolved(
    now: string,
    limit: number,
    runId: string | null = null,
  ): Promise<UnresolvedRow[]> {
    const rows = await this.sql`select u.* from unresolved_operations u
      join payments p on p.payment_id = u.payment_id
      where u.status = 'open' and u.next_check_at <= ${now}
        and p.run_id is not distinct from ${runId}
      order by u.next_check_at limit ${limit}`;
    return rows.map(toUnresolved);
  }

  async updateUnresolved(
    itemId: string,
    patch: Partial<Pick<UnresolvedRow, "status" | "checks" | "next_check_at" | "resolution">>,
    at: string,
  ): Promise<void> {
    const keys = Object.keys(patch) as (keyof typeof patch)[];
    const values: Record<string, unknown> = { ...patch, updated_at: at };
    await this.sql`update unresolved_operations
      set ${this.sql(values as Record<string, postgres.ParameterOrJSON<never>>, [...keys, "updated_at"])}
      where item_id = ${itemId}`;
  }

  async resolveUnresolvedFor(
    scope: Scope,
    paymentId: string,
    resolution: string,
    at: string,
  ): Promise<void> {
    await this
      .sql`update unresolved_operations set status = 'resolved', resolution = ${resolution}, updated_at = ${at}
      where payment_id = ${paymentId} and status = 'open'
        and merchant_id = ${scope.merchant_id} and environment = ${scope.environment}`;
  }

  async listUnresolved(scope: Scope): Promise<UnresolvedRow[]> {
    const rows = await this.sql`select * from unresolved_operations
      where merchant_id = ${scope.merchant_id} and environment = ${scope.environment} order by created_at`;
    return rows.map(toUnresolved);
  }

  async recordGuardEvent(row: GuardEventRow): Promise<void> {
    await this.sql`insert into idempotency_guard_events (event_id, merchant_id, environment, kind,
        payment_id, operation_type, detail, occurred_at)
      values (${row.event_id}, ${row.merchant_id}, ${row.environment}, ${row.kind}, ${row.payment_id},
        ${row.operation_type}, ${this.sql.json(row.detail as postgres.JSONValue)}, ${row.occurred_at})`;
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
    const rows = await this.sql`select kind, count(*)::int as n from idempotency_guard_events
      where merchant_id = ${scope.merchant_id} and environment = ${scope.environment} group by kind`;
    for (const r of rows) out[r.kind as GuardEventKind] = r.n as number;
    return out;
  }

  async countActualDuplicates(
    scope: Scope,
  ): Promise<{ payments_multi_authorized: number; orders_multi_payment: number }> {
    const [r] = await this.sql`select
      (select count(*)::int from (select a.payment_id from payment_attempts a join payments p using (payment_id)
         where a.status = 'authorized' and p.merchant_id = ${scope.merchant_id} and p.environment = ${scope.environment}
         group by a.payment_id having count(*) > 1) x) as payments_multi_authorized,
      (select count(*)::int from (select order_id from payments
         where merchant_id = ${scope.merchant_id} and environment = ${scope.environment}
           and not (status = 'failed' and active_attempt_id is null)
         group by order_id having count(*) > 1) y) as orders_multi_payment`;
    return {
      payments_multi_authorized: r!.payments_multi_authorized as number,
      orders_multi_payment: r!.orders_multi_payment as number,
    };
  }

  async findAttemptByProviderKey(
    key: string,
  ): Promise<{ attempt: AttemptRow; scope: Scope } | null> {
    const [r] = await this.sql`
      select a.*, p.merchant_id as scope_merchant, p.environment as scope_environment
      from payment_attempts a join payments p using (payment_id)
      where a.provider_operation_key = ${key}`;
    if (!r) return null;
    return {
      attempt: toAttempt(r),
      scope: {
        merchant_id: r.scope_merchant as string,
        environment: r.scope_environment as Scope["environment"],
      },
    };
  }

  async insertProviderEvent(
    row: ProviderEventRow,
  ): Promise<{ inserted: boolean; row: ProviderEventRow }> {
    const inserted = await this.sql`
      insert into provider_events (provider_id, event_id, event_type, provider_reference,
        provider_operation_key, sequence, payload, received_at, signature_timestamp, delivery_count,
        merchant_id, environment, payment_id, attempt_id, processing_status, processing_attempts,
        next_attempt_at, last_error, detail, processed_at)
      values (${row.provider_id}, ${row.event_id}, ${row.event_type}, ${row.provider_reference},
        ${row.provider_operation_key}, ${row.sequence}, ${this.sql.json(row.payload as postgres.JSONValue)},
        ${row.received_at}, ${row.signature_timestamp}, ${row.delivery_count}, ${row.merchant_id},
        ${row.environment}, ${row.payment_id}, ${row.attempt_id}, ${row.processing_status},
        ${row.processing_attempts}, ${row.next_attempt_at}, ${row.last_error},
        ${this.sql.json(row.detail as postgres.JSONValue)}, ${row.processed_at})
      on conflict (provider_id, event_id) do nothing
      returning *`;
    if (inserted.length) return { inserted: true, row: toProviderEvent(inserted[0]!) };
    const [existing] = await this.sql`
      update provider_events set delivery_count = delivery_count + 1
      where provider_id = ${row.provider_id} and event_id = ${row.event_id} returning *`;
    return { inserted: false, row: toProviderEvent(existing!) };
  }

  async getProviderEvent(provider: ProviderId, eventId: string): Promise<ProviderEventRow | null> {
    const [r] = await this.sql`select * from provider_events
      where provider_id = ${provider} and event_id = ${eventId}`;
    return r ? toProviderEvent(r) : null;
  }

  async updateProviderEvent(
    provider: ProviderId,
    eventId: string,
    patch: ProviderEventPatch,
  ): Promise<void> {
    const cols = Object.keys(patch) as Array<keyof ProviderEventPatch>;
    if (!cols.length) return;
    const values: Record<string, unknown> = { ...patch };
    if (patch.detail) values.detail = this.sql.json(patch.detail as postgres.JSONValue);
    const r = await this.sql`update provider_events set ${this.sql(values as Row, cols)}
      where provider_id = ${provider} and event_id = ${eventId}`;
    if (r.count !== 1) throw new Error(`Unknown provider event ${provider}:${eventId}`);
  }

  async listProviderEvents(filter: {
    statuses?: ProviderEventStatus[];
    payment_id?: string;
    limit: number;
  }): Promise<ProviderEventRow[]> {
    if (filter.payment_id) {
      const rows = await this
        .sql`select * from provider_events where payment_id = ${filter.payment_id}
        order by received_at, event_id limit ${filter.limit}`;
      return rows.map(toProviderEvent);
    }
    const rows = filter.statuses
      ? await this
          .sql`select * from provider_events where processing_status in ${this.sql(filter.statuses)}
          order by received_at, event_id limit ${filter.limit}`
      : await this
          .sql`select * from provider_events order by received_at, event_id limit ${filter.limit}`;
    return rows.map(toProviderEvent);
  }

  async listDueProviderEvents(now: string, limit: number): Promise<ProviderEventRow[]> {
    const rows = await this.sql`select * from provider_events
      where processing_status in ('received', 'failed') and (next_attempt_at is null or next_attempt_at <= ${now})
      order by received_at, event_id limit ${limit}`;
    return rows.map(toProviderEvent);
  }

  async maxProcessedSequence(provider: ProviderId, reference: string): Promise<number> {
    const [r] = await this.sql`select coalesce(max(sequence), 0)::int as m from provider_events
      where provider_id = ${provider} and provider_reference = ${reference}
        and processing_status in ('applied', 'ignored_already_applied', 'conflict')`;
    return num(r!.m);
  }

  async recordWebhookRejection(row: WebhookRejectionRow): Promise<void> {
    await this.sql`insert into webhook_rejections ${this.sql(row as unknown as Row)}`;
  }

  async countWebhookRejections(): Promise<Record<string, number>> {
    const rows = await this
      .sql`select reason, count(*)::int as n from webhook_rejections group by reason`;
    return Object.fromEntries(rows.map((r) => [r.reason as string, num(r.n)]));
  }

  async insertBreakerEvents(rows: BreakerEventRow[]): Promise<void> {
    if (!rows.length) return;
    await this.sql`insert into circuit_breaker_events ${this.sql(
      rows.map((r) => ({
        event_id: r.event_id,
        processor_id: r.processor_id,
        account_id: r.account_id,
        region: r.region,
        scope: r.scope,
        config_version: r.config_version,
        from_state: r.from,
        to_state: r.to,
        reason: r.reason,
        window_counts: this.sql.json(r.window as postgres.JSONValue),
        cooldown_ms: r.cooldown_ms,
        occurred_at: r.occurred_at,
        run_id: r.run_id ?? null,
      })),
    )}`;
  }

  async listBreakerEvents(limit: number, runId?: string | null): Promise<BreakerEventRow[]> {
    const all = runId === undefined;
    const rows = await this.sql`select * from circuit_breaker_events
      where ${all} or run_id is not distinct from ${runId ?? null}
      order by occurred_at desc, event_id limit ${limit}`;
    return rows.map((r) => ({
      event_id: r.event_id as string,
      processor_id: r.processor_id as ProviderId,
      account_id: r.account_id as string,
      region: r.region as string,
      scope: r.scope as string,
      config_version: r.config_version as string,
      from: r.from_state as string,
      to: r.to_state as string,
      reason: r.reason as string,
      window: r.window_counts,
      cooldown_ms: num(r.cooldown_ms),
      occurred_at: iso(r.occurred_at),
      run_id: (r.run_id as string | null) ?? null,
    }));
  }

  async insertHealthWindows(rows: HealthWindowRow[]): Promise<void> {
    if (!rows.length) return;
    await this.sql`insert into health_windows ${this.sql(rows as unknown as Row[])}
      on conflict (scope, minute) do nothing`;
  }

  // ---------------------------------------------------------------- M7 analytics / runs / users
  async listPaymentFacts(scope: Scope, q: FactQuery): Promise<PaymentFact[]> {
    const limit = Math.min(q.limit ?? MAX_FACTS, MAX_FACTS);
    const sql = this.sql;
    const where = sql`p.merchant_id = ${scope.merchant_id} and p.environment = ${scope.environment}
      ${q.from ? sql`and p.created_at >= ${q.from}` : sql``}
      ${q.to ? sql`and p.created_at < ${q.to}` : sql``}
      ${q.run_id ? sql`and p.run_id = ${q.run_id}` : sql``}`;
    const pays = await sql`select p.*, c.issuer_country, c.card_network, c.funding_type
      from payments p join credentials c on c.merchant_id = p.merchant_id
        and c.environment = p.environment and c.credential_id = p.credential_id
      where ${where} order by p.created_at, p.payment_id limit ${limit + 1}`;
    if (pays.length > limit)
      throw new Error(`fact query exceeds ${limit} payments; narrow the period`);
    if (!pays.length) return [];
    const [atts, decs, outs] = await Promise.all([
      sql`select a.* from payment_attempts a join payments p on p.payment_id = a.payment_id where ${where}`,
      sql`select distinct on (d.payment_id) d.payment_id, d.strategy from routing_decisions d
        join payments p on p.payment_id = d.payment_id
        where ${where} and d.attempt_context = 'first_attempt' order by d.payment_id, d.created_at`,
      sql`select e.payment_id,
          min(e.occurred_at) filter (where e.new_status not in ('routing', 'authorizing')) as first_outcome_at,
          bool_or(e.new_status = 'unknown') as ever_unknown
        from payment_events e join payments p on p.payment_id = e.payment_id
        where ${where} group by e.payment_id`,
    ]);
    const attempts = new Map<string, AttemptRow[]>();
    for (const r of atts) {
      const a = toAttempt(r);
      const l = attempts.get(a.payment_id);
      if (l) l.push(a);
      else attempts.set(a.payment_id, [a]);
    }
    const strategy = new Map(decs.map((r) => [r.payment_id as string, r.strategy as string]));
    const outcome = new Map(
      outs.map((r) => [
        r.payment_id as string,
        {
          first_outcome_at: r.first_outcome_at ? iso(r.first_outcome_at) : null,
          ever_unknown: Boolean(r.ever_unknown),
        },
      ]),
    );
    return pays.map((r) =>
      toFact(
        toPayment(r),
        {
          issuer_country: r.issuer_country as CredentialRow["issuer_country"],
          card_network: r.card_network as CredentialRow["card_network"],
          funding_type: r.funding_type as CredentialRow["funding_type"],
        },
        strategy.get(r.payment_id as string) ?? null,
        attempts.get(r.payment_id as string) ?? [],
        outcome.get(r.payment_id as string) ?? { first_outcome_at: null, ever_unknown: false },
      ),
    );
  }

  async listCaptures(scope: Scope, paymentId: string): Promise<CaptureRow[]> {
    const rows = await this
      .sql`select c.* from captures c join payments p on p.payment_id = c.payment_id
      where c.payment_id = ${paymentId} and p.merchant_id = ${scope.merchant_id}
        and p.environment = ${scope.environment} order by c.created_at`;
    return rows.map(toCapture);
  }

  async listOperationsForPayment(scope: Scope, paymentId: string): Promise<OperationRow[]> {
    const rows = await this.sql`select * from operations where payment_id = ${paymentId}
      and merchant_id = ${scope.merchant_id} and environment = ${scope.environment} order by created_at`;
    return rows.map(toOperation);
  }

  async insertRun(row: RunRow): Promise<void> {
    await this.sql`insert into runs (run_id, merchant_id, environment, kind, label, scenario, seed,
        manifest, created_at, completed_at)
      values (${row.run_id}, ${row.merchant_id}, ${row.environment}, ${row.kind}, ${row.label},
        ${row.scenario}, ${row.seed}, ${this.sql.json(row.manifest as never)}, ${row.created_at},
        ${row.completed_at})`;
  }

  async completeRun(runId: string, manifest: Record<string, unknown>, at: string): Promise<void> {
    const r = await this.sql`update runs set manifest = ${this.sql.json(manifest as never)},
      completed_at = ${at} where run_id = ${runId} and completed_at is null`;
    if (!r.count) throw new Error(`run ${runId} not found or already completed`);
  }

  async listRuns(scope: Scope): Promise<RunRow[]> {
    const rows = await this.sql`select * from runs where merchant_id = ${scope.merchant_id}
      and environment = ${scope.environment} order by created_at desc`;
    return rows.map(toRun);
  }

  async getRun(scope: Scope, runId: string): Promise<RunRow | null> {
    const [r] = await this.sql`select * from runs where run_id = ${runId}
      and merchant_id = ${scope.merchant_id} and environment = ${scope.environment}`;
    return r ? toRun(r) : null;
  }

  async insertExperiment(row: ExperimentRow): Promise<void> {
    await this.sql`insert into experiments (experiment_id, merchant_id, environment, experiment_key,
        kind, title, definition, definition_sha256, status, manifest, comparisons, error, created_by,
        created_at, completed_at)
      values (${row.experiment_id}, ${row.merchant_id}, ${row.environment}, ${row.experiment_key},
        ${row.kind}, ${row.title}, ${this.sql.json(row.definition as never)}, ${row.definition_sha256},
        ${row.status}, ${this.sql.json(row.manifest as never)}, ${this.sql.json(row.comparisons as never)},
        ${row.error}, ${row.created_by}, ${row.created_at}, ${row.completed_at})`;
  }

  async insertExperimentArm(row: ExperimentArmRow): Promise<void> {
    await this
      .sql`insert into experiment_arms (experiment_id, arm_id, seed, label, population_sha256,
        metrics, http, wall_ms)
      values (${row.experiment_id}, ${row.arm_id}, ${row.seed}, ${row.label}, ${row.population_sha256},
        ${this.sql.json(row.metrics as never)}, ${this.sql.json(row.http as never)}, ${row.wall_ms})`;
  }

  async finishExperiment(
    experimentId: string,
    result: {
      status: Exclude<ExperimentRow["status"], "running">;
      manifest: Record<string, unknown>;
      comparisons: unknown[];
      error: string | null;
    },
    at: string,
  ): Promise<void> {
    const r = await this.sql`update experiments set status = ${result.status},
        manifest = ${this.sql.json(result.manifest as never)},
        comparisons = ${this.sql.json(result.comparisons as never)}, error = ${result.error},
        completed_at = ${at}
      where experiment_id = ${experimentId} and status = 'running'`;
    if (!r.count) throw new Error("a finished experiment is immutable");
  }

  async getExperiment(scope: Scope, experimentId: string): Promise<ExperimentRow | null> {
    const [r] = await this.sql`select * from experiments where experiment_id = ${experimentId}
      and merchant_id = ${scope.merchant_id} and environment = ${scope.environment}`;
    return r ? toExperiment(r) : null;
  }

  async listExperiments(scope: Scope, limit: number): Promise<ExperimentRow[]> {
    const rows = await this.sql`select * from experiments where merchant_id = ${scope.merchant_id}
      and environment = ${scope.environment} order by created_at desc limit ${limit}`;
    return rows.map(toExperiment);
  }

  async failRunningExperiments(error: string, at: string): Promise<string[]> {
    const rows = await this.sql`update experiments set status = 'failed', error = ${error},
        completed_at = ${at}
      where status = 'running' returning experiment_id`;
    return rows.map((r) => r.experiment_id as string);
  }

  async listExperimentArms(scope: Scope, experimentId: string): Promise<ExperimentArmRow[]> {
    const rows = await this
      .sql`select a.* from experiment_arms a join experiments e using (experiment_id)
      where a.experiment_id = ${experimentId} and e.merchant_id = ${scope.merchant_id}
        and e.environment = ${scope.environment}
      order by a.seed, a.arm_id`;
    return rows.map((r) => ({
      experiment_id: r.experiment_id as string,
      arm_id: r.arm_id as string,
      seed: Number(r.seed),
      label: r.label as string,
      population_sha256: r.population_sha256 as string,
      metrics: r.metrics as Record<string, unknown>,
      http: r.http as Record<string, number>,
      wall_ms: Number(r.wall_ms),
    }));
  }

  async insertUser(row: UserRow): Promise<void> {
    await this.sql`insert into app_users (user_id, merchant_id, environment, display_name, role,
        created_at, disabled_at)
      values (${row.user_id}, ${row.merchant_id}, ${row.environment}, ${row.display_name},
        ${row.role}, ${row.created_at}, ${row.disabled_at})
      on conflict (user_id) do update set display_name = excluded.display_name,
        role = excluded.role, disabled_at = excluded.disabled_at`;
  }

  async getUser(userId: string): Promise<UserRow | null> {
    const [r] = await this.sql`select * from app_users where user_id = ${userId}`;
    return r ? toUser(r) : null;
  }

  async listUsers(scope: Scope): Promise<UserRow[]> {
    const rows = await this.sql`select * from app_users where merchant_id = ${scope.merchant_id}
      and environment = ${scope.environment} order by role, user_id`;
    return rows.map(toUser);
  }

  async insertCapture(row: CaptureRow): Promise<void> {
    await this.sql`
      insert into captures (capture_id, payment_id, attempt_id, provider_operation_key,
        amount_minor, currency, status, raw_code, created_at, updated_at)
      values (${row.capture_id}, ${row.payment_id}, ${row.attempt_id}, ${row.provider_operation_key},
        ${row.amount_minor}, ${row.currency}, ${row.status}, ${row.raw_code}, ${row.created_at},
        ${row.updated_at})`;
  }

  async updateCapture(
    captureId: string,
    patch: Pick<CaptureRow, "status" | "raw_code">,
    at: string,
  ): Promise<CaptureRow> {
    const [r] = await this.sql`
      update captures set status = ${patch.status}, raw_code = ${patch.raw_code}, updated_at = ${at}
      where capture_id = ${captureId} returning *`;
    if (!r) throw new Error(`Unknown capture ${captureId}`);
    return toCapture(r);
  }
}
