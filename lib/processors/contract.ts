import type { CurrencyCode } from "../money/currency.ts";
import type {
  CardNetwork,
  CountryCode,
  FundingType,
  ProviderId,
  TokenType,
} from "../payments/types.ts";

/**
 * The provider adapter contract (Section 06). Every processor — simulated or real sandbox —
 * implements exactly this interface, so orchestration code never depends on provider internals.
 *
 * Key semantics:
 *  - `provider_operation_key` is RailIQ's stable, provider-specific idempotency key for ONE
 *    logical operation on ONE account. Retrying the same operation reuses it.
 *  - An `unknown` outcome means RailIQ did not receive an authoritative answer. The provider
 *    may still have authorized. It is NOT a failure and must never trigger failover.
 *  - A `not_found` status lookup is not proof that nothing happened (see `definitive`).
 */

/** Normalized reason codes (Section 13, Step 12). Raw provider codes are kept separately. */
export type NormalizedReason =
  | "approved"
  | "processor_unavailable"
  | "confirmed_technical_failure"
  | "insufficient_funds"
  | "suspected_fraud"
  | "issuer_retry_prohibited"
  | "invalid_credentials"
  | "expired_card"
  | "authentication_required"
  | "authentication_failed"
  | "route_not_supported"
  | "unknown_outcome"
  | "unclassified_decline";

/** Whether a failure came from the issuer, from infrastructure, or from route capability. */
export type FailureClass = "issuer_decline" | "technical" | "capability";

/** Information a provider legitimately receives about the credential (no PAN/CVV/expiry). */
export interface ProviderVisibleCredential {
  credential_id: string;
  token_type: TokenType;
  token_provider: ProviderId | null;
  card_network: CardNetwork;
  issuer_country: CountryCode;
  funding_type: FundingType;
}

export interface AuthorizationRequest {
  provider_operation_key: string;
  merchant_reference: string; // RailIQ payment_id, used for correlation
  attempt_id: string;
  amount_minor: number;
  currency: CurrencyCode;
  credential: ProviderVisibleCredential;
  capture_method: "manual" | "automatic";
  /** Present only when resuming after a completed customer authentication. */
  authentication?: { authentication_id: string };
}

interface ResultBase {
  /** Virtual (simulated) or measured latency of the provider call, in milliseconds. */
  latency_ms: number;
}

export type AuthorizationResult =
  | (ResultBase & {
      outcome: "authorized";
      provider_reference: string;
      raw_code: string;
      normalized_reason: "approved";
      captured: boolean;
    })
  | (ResultBase & {
      /** Confirmed failure: the provider definitively did NOT authorize. */
      outcome: "declined";
      provider_reference: string;
      raw_code: string;
      normalized_reason: Exclude<NormalizedReason, "approved" | "unknown_outcome">;
      failure_class: FailureClass;
    })
  | (ResultBase & {
      outcome: "requires_action";
      provider_reference: string;
      raw_code: string;
      normalized_reason: "authentication_required";
      next_action: { type: "authenticate"; authentication_id: string };
    })
  | (ResultBase & {
      /** No authoritative response (timeout, connection reset). Provider state is unknown. */
      outcome: "unknown";
      provider_reference: null;
      error: "timeout" | "connection_reset";
      normalized_reason: "unknown_outcome";
    })
  | (ResultBase & {
      /** Request rejected before execution (validation / idempotency conflict). Not executed. */
      outcome: "rejected";
      provider_reference: null;
      raw_code: "idempotency_conflict" | "invalid_request";
    });

export type ProviderPaymentState =
  | "requires_action"
  | "authorized"
  | "declined"
  | "failed"
  | "captured"
  | "voided"
  | "refunded"
  | "partially_refunded";

export type ProcessorPaymentStatus =
  | {
      lookup: "ok";
      found: true;
      provider_reference: string;
      provider_operation_key: string;
      status: ProviderPaymentState;
      /** True when this status is authoritative for the authorization outcome. */
      definitive: boolean;
      amount_authorized_minor: number;
      amount_captured_minor: number;
      amount_refunded_minor: number;
      currency: CurrencyCode;
      raw_code: string;
    }
  | {
      lookup: "ok";
      found: false;
      /** Absence of a record is NOT proof of non-execution (e.g. eventual consistency). */
      definitive: false;
    }
  | {
      lookup: "unavailable";
      definitive: false;
    };

export interface CaptureRequest {
  provider_operation_key: string;
  provider_reference: string;
  amount_minor: number;
}

export interface VoidRequest {
  provider_operation_key: string;
  provider_reference: string;
}

export interface RefundRequest {
  provider_operation_key: string;
  provider_reference: string;
  amount_minor: number;
}

export type LifecycleResult =
  | (ResultBase & { outcome: "succeeded"; provider_reference: string; raw_code: string })
  | (ResultBase & { outcome: "failed"; provider_reference: string | null; raw_code: string })
  | (ResultBase & { outcome: "unknown"; provider_reference: null; error: "timeout" });

export type CaptureResult = LifecycleResult;
export type VoidResult = LifecycleResult;
export type RefundResult = LifecycleResult;

export interface ProcessorHealth {
  provider_id: string;
  /** Provider's self-reported status. Contextual only — not proof of account/region health. */
  status: "operational" | "degraded" | "outage";
  reported_at: string;
}

export interface PaymentProcessor {
  readonly providerId: string;
  readonly environment: "simulation" | "sandbox";
  authorize(request: AuthorizationRequest): Promise<AuthorizationResult>;
  capture(request: CaptureRequest): Promise<CaptureResult>;
  /** Look up by stable reference: either the provider_operation_key or the provider_reference. */
  getPaymentStatus(reference: string): Promise<ProcessorPaymentStatus>;
  voidAuthorization(request: VoidRequest): Promise<VoidResult>;
  refund(request: RefundRequest): Promise<RefundResult>;
  getHealth(): Promise<ProcessorHealth>;
}
