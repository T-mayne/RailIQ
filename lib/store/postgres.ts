import postgres from "postgres";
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
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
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
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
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
    created_at: iso(r.created_at),
    completed_at: isoOrNull(r.completed_at),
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

  async claimOperation(op: OperationRow): Promise<ClaimResult> {
    const inserted = await this.sql`
      insert into operations (operation_id, merchant_id, environment, operation_type,
        idempotency_key, request_hash, status, created_at)
      values (${op.operation_id}, ${op.merchant_id}, ${op.environment}, ${op.operation_type},
        ${op.idempotency_key}, ${op.request_hash}, 'in_progress', ${op.created_at})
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

  async insertPayment(row: PaymentRow, event: PaymentEventRow): Promise<void> {
    try {
      await this.sql.begin(async (tx) => {
        await tx`
          insert into payments (payment_id, merchant_id, environment, order_id, credential_id,
            amount_minor, currency, capture_method, status, processor_id, active_attempt_id,
            failure_reason, amount_captured_minor, policy_version, created_at, updated_at)
          values (${row.payment_id}, ${row.merchant_id}, ${row.environment}, ${row.order_id},
            ${row.credential_id}, ${row.amount_minor}, ${row.currency}, ${row.capture_method},
            ${row.status}, ${row.processor_id}, ${row.active_attempt_id}, ${row.failure_reason},
            ${row.amount_captured_minor}, ${row.policy_version}, ${row.created_at}, ${row.updated_at})`;
        await this.insertEvent(tx, event);
      });
    } catch (e) {
      if (isUniqueViolation(e, "payments_merchant_id_environment_order_id_key")) {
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
        pricing_version, actual_fee_minor, created_at, updated_at)
      values (${row.attempt_id}, ${row.payment_id}, ${row.attempt_index}, ${row.processor_id},
        ${row.provider_operation_key}, ${row.provider_reference}, ${row.status}, ${row.raw_code},
        ${row.normalized_reason}, ${row.failure_class}, ${row.latency_ms}, ${row.account_id},
        ${row.estimated_fee_minor}, ${row.fee_currency}, ${this.sql.json(row.fee_breakdown as postgres.JSONValue)},
        ${row.pricing_version}, ${row.actual_fee_minor}, ${row.created_at}, ${row.updated_at})`;
  }

  async insertRoutingDecision(row: RoutingDecisionRow): Promise<void> {
    await this.sql`
      insert into routing_decisions (decision_id, payment_id, attempt_id, strategy, policy_version,
        registry_version, pricing_book, model_version, fx_snapshot_id, selected_processor,
        tie_break_rule, selection_propensity, candidates, excluded, created_at)
      values (${row.decision_id}, ${row.payment_id}, ${row.attempt_id}, ${row.strategy},
        ${row.policy_version}, ${row.registry_version}, ${row.pricing_book}, ${row.model_version},
        ${row.fx_snapshot_id}, ${row.selected_processor}, ${row.tie_break_rule},
        ${row.selection_propensity}, ${this.sql.json(row.candidates as postgres.JSONValue)},
        ${this.sql.json(row.excluded as postgres.JSONValue)}, ${row.created_at})`;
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
