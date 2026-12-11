import type { NormalizedReason } from "../processors/contract.ts";
import type { FactQuery, PaymentFact } from "../analytics/facts.ts";
import type { CurrencyCode } from "../money/currency.ts";
import type { CardNetwork, CountryCode, ProviderId } from "../payments/types.ts";
import type { PaymentEvent, PaymentStatus } from "../payments/state-machine.ts";
import type { RoutingPolicyRow } from "../policies/policy.ts";

/**
 * Persistence port for the merchant API (M3). Two implementations share one contract suite:
 * `MemoryPaymentStore` (tests, demos) and `PostgresPaymentStore` (local Supabase Postgres).
 *
 * Rules every implementation must keep:
 *  - Every read and write is scoped by merchant + environment.
 *  - Operation (idempotency) claims and payment status changes are atomic compare-and-set.
 *  - Nothing here is held open across a provider call: callers persist intent, commit, call
 *    the provider, then persist the result.
 */

export type Environment = "simulation" | "sandbox";

export interface Scope {
  merchant_id: string;
  environment: Environment;
}

export interface ApiKeyRow extends Scope {
  key_id: string;
  prefix: string;
}

export interface CredentialRow {
  credential_id: string;
  customer_id: string;
  /** Synthetic issuer (as a BIN/IIN lookup would provide pre-route). */
  issuer_id: string;
  issuer_country: CountryCode;
  card_network: CardNetwork;
  funding_type: "credit" | "debit" | "prepaid";
  token_type: "network_token" | "vault_token" | "psp_token";
  token_provider: ProviderId | null;
  status: "active" | "expired";
  compatible_providers: ProviderId[];
  supports_authentication: boolean;
}

export interface PaymentRow extends Scope {
  payment_id: string;
  order_id: string;
  credential_id: string;
  amount_minor: number;
  currency: CurrencyCode;
  capture_method: "manual";
  status: PaymentStatus;
  processor_id: ProviderId | null;
  active_attempt_id: string | null;
  failure_reason: string | null;
  amount_captured_minor: number;
  policy_version: string;
  /** M7: data run this payment belongs to (live API traffic, populate, experiment). */
  run_id?: string | null;
  created_at: string;
  updated_at: string;
}

export type RunKind = "live" | "populate" | "experiment";
export interface RunRow extends Scope {
  run_id: string;
  kind: RunKind;
  label: string;
  scenario: string | null;
  seed: string | null;
  manifest: Record<string, unknown>;
  created_at: string;
  completed_at: string | null;
}

/** M8: a stored experiment (definition, status, manifest, paired comparisons). */
export type ExperimentStatus = "running" | "completed" | "failed" | "cancelled";
export interface ExperimentRow extends Scope {
  experiment_id: string;
  experiment_key: string;
  kind: "reference" | "lab";
  title: string;
  definition: Record<string, unknown>;
  definition_sha256: string;
  status: ExperimentStatus;
  manifest: Record<string, unknown>;
  comparisons: unknown[];
  error: string | null;
  created_by: string;
  created_at: string;
  completed_at: string | null;
}
/** One arm's metrics for one seed (append-only). */
export interface ExperimentArmRow {
  experiment_id: string;
  arm_id: string;
  seed: number;
  label: string;
  population_sha256: string;
  metrics: Record<string, unknown>;
  http: Record<string, number>;
  wall_ms: number;
}

export type Role = "viewer" | "analyst" | "admin";
export interface UserRow extends Scope {
  user_id: string;
  display_name: string;
  role: Role;
  created_at: string;
  disabled_at: string | null;
}

export type AttemptStatus =
  | "intent_recorded"
  | "authorized"
  | "requires_action"
  | "confirmed_failure"
  | "rejected_not_executed"
  | "unknown";

export interface AttemptRow {
  attempt_id: string;
  payment_id: string;
  attempt_index: number;
  processor_id: ProviderId;
  account_id: string;
  provider_operation_key: string;
  provider_reference: string | null;
  status: AttemptStatus;
  /** Fee estimate made BEFORE the call (M4). Never overwritten; actual fee arrives in M12. */
  estimated_fee_minor: number;
  fee_currency: CurrencyCode;
  fee_breakdown: unknown;
  pricing_version: string;
  actual_fee_minor: number | null;
  /** first_attempt, or the single V1 retry after a confirmed failure (M5). */
  attempt_context: "first_attempt" | "retry";
  /** Set when the provider asked for customer authentication (resume key, not a secret). */
  authentication_id: string | null;
  raw_code: string | null;
  normalized_reason: NormalizedReason | null;
  failure_class: string | null;
  latency_ms: number | null;
  created_at: string;
  updated_at: string;
}

export type AttemptPatch = Partial<
  Pick<
    AttemptRow,
    | "provider_reference"
    | "status"
    | "raw_code"
    | "normalized_reason"
    | "failure_class"
    | "latency_ms"
    | "authentication_id"
  >
>;

export interface CaptureRow {
  capture_id: string;
  payment_id: string;
  attempt_id: string;
  provider_operation_key: string;
  amount_minor: number;
  currency: CurrencyCode;
  status: "intent_recorded" | "succeeded" | "failed" | "unknown";
  raw_code: string | null;
  created_at: string;
  updated_at: string;
}

/** Append-only evidence for one routing decision (spec §12 decision trace). */
export interface RoutingDecisionRow {
  decision_id: string;
  payment_id: string;
  attempt_id: string | null;
  strategy: string;
  policy_version: string;
  registry_version: string;
  pricing_book: string;
  model_version: string;
  fx_snapshot_id: string;
  selected_processor: ProviderId | null;
  tie_break_rule: string;
  selection_propensity: number;
  candidates: unknown;
  excluded: unknown;
  attempt_context: "first_attempt" | "retry";
  /** For retries: the failed attempt and the retry-table reason that allowed it. */
  retry: unknown;
  /** M6: per-processor health check at decision time (breaker states, probe, block reason). */
  health: unknown;
  created_at: string;
}

export interface PaymentEventRow {
  event_id: string;
  payment_id: string;
  type: PaymentEvent | "created";
  previous_status: PaymentStatus | null;
  new_status: PaymentStatus;
  source: "api" | "provider_result" | "status_verification" | "recovery" | "provider_webhook";
  correlation_id: string | null;
  detail: Record<string, unknown>;
  occurred_at: string;
}

export type OperationType =
  "payment.create" | "payment.capture" | "payment.cancel" | "payment.authenticate";

export interface OperationRow extends Scope {
  operation_id: string;
  operation_type: OperationType;
  idempotency_key: string;
  request_hash: string;
  status: "in_progress" | "completed";
  payment_id: string | null;
  response_status: number | null;
  response_body: unknown;
  /** Execution lease (M5): who is running this operation and until when. */
  lease_owner: string | null;
  lease_expires_at: string | null;
  created_at: string;
  completed_at: string | null;
  /** M7: run whose clock and recovery own this operation (null = untagged service). */
  run_id?: string | null;
}

/** Item in the unresolved-operations queue (M5): bounded re-verification with backoff. */
export interface UnresolvedRow extends Scope {
  item_id: string;
  payment_id: string;
  kind: "verify_authorization" | "verify_capture" | "verify_cancel";
  reason: string;
  status: "open" | "resolved" | "exhausted";
  checks: number;
  max_checks: number;
  next_check_at: string;
  resolution: string | null;
  created_at: string;
  updated_at: string;
}

/** Duplicate-protection evidence (M5, IDEM-06). Append-only. */
export type GuardEventKind =
  | "idempotent_replay"
  | "idempotency_in_progress"
  | "idempotency_conflict"
  | "duplicate_order"
  | "failover_blocked_unknown"
  | "stale_transition_rejected";
export interface GuardEventRow extends Scope {
  event_id: string;
  kind: GuardEventKind;
  payment_id: string | null;
  operation_type: string | null;
  detail: Record<string, unknown>;
  occurred_at: string;
}

export type ClaimResult = { claimed: true } | { claimed: false; existing: OperationRow };

export interface TransitionInput {
  from: PaymentStatus;
  to: PaymentStatus;
  event: Omit<PaymentEventRow, "payment_id" | "previous_status" | "new_status">;
  patch?: Partial<
    Pick<
      PaymentRow,
      "processor_id" | "active_attempt_id" | "failure_reason" | "amount_captured_minor"
    >
  >;
}

export class DuplicateOrderError extends Error {
  constructor(readonly order_id: string) {
    super(`Order ${order_id} already has a payment`);
    this.name = "DuplicateOrderError";
  }
}

export type ProviderEventStatus =
  | "received"
  | "applied"
  | "ignored_already_applied"
  | "ignored_stale"
  | "ignored_unsupported"
  | "conflict"
  | "failed"
  | "dead_lettered";

/** A provider webhook event, durably received before acknowledgement (M6). */
export interface ProviderEventRow {
  provider_id: ProviderId;
  event_id: string;
  event_type: string;
  provider_reference: string;
  provider_operation_key: string;
  sequence: number;
  /** Allow-listed, redacted copy of the payload. */
  payload: Record<string, unknown>;
  received_at: string;
  signature_timestamp: string;
  delivery_count: number;
  merchant_id: string | null;
  environment: string | null;
  payment_id: string | null;
  attempt_id: string | null;
  processing_status: ProviderEventStatus;
  processing_attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  detail: Record<string, unknown>;
  processed_at: string | null;
}
export type ProviderEventPatch = Partial<
  Pick<
    ProviderEventRow,
    | "merchant_id"
    | "environment"
    | "payment_id"
    | "attempt_id"
    | "processing_status"
    | "processing_attempts"
    | "next_attempt_at"
    | "last_error"
    | "detail"
    | "processed_at"
  >
>;

export interface WebhookRejectionRow {
  rejection_id: string;
  provider_id: string;
  reason: string;
  received_at: string;
}

/** M7b: append-only audit entry, scoped to a merchant workspace. */
export interface AuditRow extends Scope {
  actor: string;
  action: string;
  entity: string;
  previous: unknown;
  new: unknown;
  at: string;
}

export interface BreakerEventRow {
  event_id: string;
  processor_id: ProviderId;
  account_id: string;
  region: string;
  scope: string;
  config_version: string;
  from: string;
  to: string;
  reason: string;
  window: unknown;
  cooldown_ms: number;
  occurred_at: string;
  /** M7b: run whose clock produced the transition (null = untagged service). */
  run_id?: string | null;
}

export interface HealthWindowRow {
  processor_id: ProviderId;
  account_id: string;
  region: string;
  scope: string;
  minute: string;
  requests: number;
  technical: number;
  timeouts: number;
  issuer_declines: number;
  p50_ms: number | null;
  p95_ms: number | null;
  p99_ms: number | null;
}

export interface PaymentStore {
  findApiKeyByHash(hash: string): Promise<ApiKeyRow | null>;
  getCredential(scope: Scope, credentialId: string): Promise<CredentialRow | null>;
  /** M7b: synthetic credential metadata for the console pickers (ordered by id). */
  listCredentials(
    scope: Scope,
    q: { status?: CredentialRow["status"]; limit: number },
  ): Promise<CredentialRow[]>;

  /** Atomically insert the operation, or return the existing one with the same key. */
  claimOperation(op: OperationRow): Promise<ClaimResult>;
  completeOperation(
    operationId: string,
    result: { response_status: number; response_body: unknown; payment_id: string | null },
  ): Promise<void>;

  /**
   * Insert a payment and its `created` event, and link it to the creating operation, in one
   * transaction. Throws DuplicateOrderError on order reuse.
   */
  insertPayment(row: PaymentRow, event: PaymentEventRow, operationId?: string): Promise<void>;
  /** Extend this owner's lease; false if the lease was lost (taken over or completed). */
  renewLease(operationId: string, owner: string, until: string): Promise<boolean>;
  /** In-progress operations whose lease expired before `now` (system recovery; unscoped). */
  /** Only operations of `runId` (null = untagged): each run recovers with its own clock. */
  listExpiredOperations(now: string, limit: number, runId?: string | null): Promise<OperationRow[]>;
  /** CAS takeover of an expired lease. */
  takeOverLease(operationId: string, owner: string, now: string, until: string): Promise<boolean>;
  /** Delete an in-progress operation that never created anything (safe to retry the key). */
  releaseOperation(operationId: string): Promise<void>;

  insertPolicy(row: RoutingPolicyRow): Promise<void>;
  getPolicy(scope: Scope, policyId: string): Promise<RoutingPolicyRow | null>;
  getActivePolicy(scope: Scope): Promise<RoutingPolicyRow | null>;
  listPolicies(scope: Scope): Promise<RoutingPolicyRow[]>;
  /** Archive the active version and activate `policyId` atomically; audited. */
  activatePolicy(
    scope: Scope,
    policyId: string,
    actor: string,
    at: string,
  ): Promise<{ archived: string | null }>;

  /** Open (or keep open) one queue item per payment + kind. */
  enqueueUnresolved(row: UnresolvedRow): Promise<void>;
  /** Only items whose payment belongs to `runId` (null = untagged). */
  listDueUnresolved(now: string, limit: number, runId?: string | null): Promise<UnresolvedRow[]>;
  updateUnresolved(
    itemId: string,
    patch: Partial<Pick<UnresolvedRow, "status" | "checks" | "next_check_at" | "resolution">>,
    at: string,
  ): Promise<void>;
  resolveUnresolvedFor(
    scope: Scope,
    paymentId: string,
    resolution: string,
    at: string,
  ): Promise<void>;
  listUnresolved(scope: Scope): Promise<UnresolvedRow[]>;

  recordGuardEvent(row: GuardEventRow): Promise<void>;
  countGuardEvents(scope: Scope): Promise<Record<GuardEventKind, number>>;
  /** Actual duplicate authorizations: payments with >1 authorized attempt, orders with >1 payment. */
  countActualDuplicates(
    scope: Scope,
  ): Promise<{ payments_multi_authorized: number; orders_multi_payment: number }>;
  getPayment(scope: Scope, paymentId: string): Promise<PaymentRow | null>;
  /**
   * Compare-and-set: move the payment from `from` to `to` and append the event, atomically.
   * Returns the updated row, or null if the payment was no longer in `from`.
   */
  transitionPayment(
    scope: Scope,
    paymentId: string,
    input: TransitionInput,
  ): Promise<PaymentRow | null>;
  listPaymentEvents(scope: Scope, paymentId: string): Promise<PaymentEventRow[]>;

  insertAttempt(row: AttemptRow): Promise<void>;
  updateAttempt(attemptId: string, patch: AttemptPatch, at: string): Promise<AttemptRow>;
  listAttempts(scope: Scope, paymentId: string): Promise<AttemptRow[]>;

  insertRoutingDecision(row: RoutingDecisionRow): Promise<void>;
  listRoutingDecisions(scope: Scope, paymentId: string): Promise<RoutingDecisionRow[]>;

  /** Attempt by provider operation key, with its payment's scope (webhook matching). */
  findAttemptByProviderKey(key: string): Promise<{ attempt: AttemptRow; scope: Scope } | null>;

  // ---- M6: provider events (webhooks), breaker transitions, health windows
  /** Insert, or on (provider, event_id) conflict increment delivery_count and return the existing row. */
  insertProviderEvent(row: ProviderEventRow): Promise<{ inserted: boolean; row: ProviderEventRow }>;
  getProviderEvent(provider: ProviderId, eventId: string): Promise<ProviderEventRow | null>;
  updateProviderEvent(
    provider: ProviderId,
    eventId: string,
    patch: ProviderEventPatch,
  ): Promise<void>;
  listProviderEvents(filter: {
    statuses?: ProviderEventStatus[];
    payment_id?: string;
    limit: number;
  }): Promise<ProviderEventRow[]>;
  /** received/failed events whose next attempt is due. */
  listDueProviderEvents(now: string, limit: number): Promise<ProviderEventRow[]>;
  /** Highest sequence already processed (applied / already applied / conflict) for a reference; 0 if none. */
  maxProcessedSequence(provider: ProviderId, reference: string): Promise<number>;
  recordWebhookRejection(row: WebhookRejectionRow): Promise<void>;
  countWebhookRejections(): Promise<Record<string, number>>;
  insertBreakerEvents(rows: BreakerEventRow[]): Promise<void>;
  /** M7b: append an audit entry (append-only; never updated or deleted). */
  appendAudit(row: AuditRow): Promise<void>;
  /** M7b: newest first, this workspace only. */
  listAudit(scope: Scope, limit: number): Promise<AuditRow[]>;
  /** Newest first. `runId` given (incl. null) = only that run's transitions; omitted = all. */
  listBreakerEvents(limit: number, runId?: string | null): Promise<BreakerEventRow[]>;
  insertHealthWindows(rows: HealthWindowRow[]): Promise<void>;

  // ---- M7: analytics, runs, users
  /** One scoped query for analytics facts (payments + credential metadata + attempts). */
  listPaymentFacts(scope: Scope, q: FactQuery): Promise<PaymentFact[]>;
  listCaptures(scope: Scope, paymentId: string): Promise<CaptureRow[]>;
  listOperationsForPayment(scope: Scope, paymentId: string): Promise<OperationRow[]>;
  insertRun(row: RunRow): Promise<void>;
  completeRun(runId: string, manifest: Record<string, unknown>, at: string): Promise<void>;
  listRuns(scope: Scope): Promise<RunRow[]>;
  getRun(scope: Scope, runId: string): Promise<RunRow | null>;
  // ---- M8 experiments ----
  insertExperiment(row: ExperimentRow): Promise<void>;
  insertExperimentArm(row: ExperimentArmRow): Promise<void>;
  /** Leave 'running' exactly once; afterwards the experiment is immutable. */
  finishExperiment(
    experimentId: string,
    result: {
      status: Exclude<ExperimentStatus, "running">;
      manifest: Record<string, unknown>;
      comparisons: unknown[];
      error: string | null;
    },
    at: string,
  ): Promise<void>;
  getExperiment(scope: Scope, experimentId: string): Promise<ExperimentRow | null>;
  listExperiments(scope: Scope, limit: number): Promise<ExperimentRow[]>;
  listExperimentArms(scope: Scope, experimentId: string): Promise<ExperimentArmRow[]>;
  /** Startup: experiments left 'running' by a previous process become 'failed' (never resumed). */
  failRunningExperiments(error: string, at: string): Promise<string[]>;
  insertUser(row: UserRow): Promise<void>;
  getUser(userId: string): Promise<UserRow | null>;
  listUsers(scope: Scope): Promise<UserRow[]>;

  insertCapture(row: CaptureRow): Promise<void>;
  updateCapture(
    captureId: string,
    patch: Pick<CaptureRow, "status" | "raw_code">,
    at: string,
  ): Promise<CaptureRow>;
}
