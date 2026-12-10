import type { NormalizedReason } from "../processors/contract.ts";
import type { CurrencyCode } from "../money/currency.ts";
import type { CardNetwork, CountryCode, ProviderId } from "../payments/types.ts";
import type { PaymentEvent, PaymentStatus } from "../payments/state-machine.ts";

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
  created_at: string;
  updated_at: string;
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
  created_at: string;
}

export interface PaymentEventRow {
  event_id: string;
  payment_id: string;
  type: PaymentEvent | "created";
  previous_status: PaymentStatus | null;
  new_status: PaymentStatus;
  source: "api" | "provider_result" | "status_verification";
  correlation_id: string | null;
  detail: Record<string, unknown>;
  occurred_at: string;
}

export type OperationType = "payment.create" | "payment.capture" | "payment.cancel";

export interface OperationRow extends Scope {
  operation_id: string;
  operation_type: OperationType;
  idempotency_key: string;
  request_hash: string;
  status: "in_progress" | "completed";
  payment_id: string | null;
  response_status: number | null;
  response_body: unknown;
  created_at: string;
  completed_at: string | null;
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

export interface PaymentStore {
  findApiKeyByHash(hash: string): Promise<ApiKeyRow | null>;
  getCredential(scope: Scope, credentialId: string): Promise<CredentialRow | null>;

  /** Atomically insert the operation, or return the existing one with the same key. */
  claimOperation(op: OperationRow): Promise<ClaimResult>;
  completeOperation(
    operationId: string,
    result: { response_status: number; response_body: unknown; payment_id: string | null },
  ): Promise<void>;

  /** Insert a payment and its `created` event. Throws DuplicateOrderError on order reuse. */
  insertPayment(row: PaymentRow, event: PaymentEventRow): Promise<void>;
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

  insertCapture(row: CaptureRow): Promise<void>;
  updateCapture(
    captureId: string,
    patch: Pick<CaptureRow, "status" | "raw_code">,
    at: string,
  ): Promise<CaptureRow>;
}
