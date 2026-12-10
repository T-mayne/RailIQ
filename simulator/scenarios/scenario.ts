import type { ProviderId } from "../../lib/payments/types.ts";

/**
 * A scenario is versioned configuration of the simulated world's conditions.
 * Injections are SIMULATION-ONLY fault controls (like the Simulator screen's
 * "timeout after approval" or "insufficient funds" options). They change the hidden world,
 * never RailIQ's code paths, so RailIQ must handle them exactly as it would a natural event.
 */

export type Injection =
  | { kind: "technical_failure" } // provider fails before reaching the issuer
  | { kind: "provider_outage" } // provider unavailable for this request
  | {
      kind: "shared_issuer_decline";
      reason:
        | "insufficient_funds"
        | "suspected_fraud"
        | "issuer_retry_prohibited"
        | "invalid_credentials"
        | "unclassified_decline";
    }
  | { kind: "authentication_required" }
  | { kind: "approved_then_response_lost" } // provider authorizes; response never arrives
  | { kind: "request_lost" } // request never reaches the provider
  | { kind: "approve" }; // force approval (no shared condition, no route decline)

export interface ProviderConditions {
  outage?: boolean;
  technical_error_multiplier?: number;
  latency_multiplier?: number;
  lost_response_rate?: number;
  status_lookup_available?: boolean;
  /** Delay before a provider record becomes visible to status lookup (eventual consistency). */
  status_visibility_lag_ms?: number;
}

export interface Scenario {
  scenario_id: string;
  version: string;
  /** Root seed for all hidden outcome draws. */
  seed: number;
  providers?: Partial<Record<ProviderId, ProviderConditions>>;
  /** Per-payment, per-provider injections ("*" = any provider). First delivery only. */
  injections?: Record<string, Partial<Record<ProviderId | "*", Injection>>>;
}

export const NORMAL_SCENARIO_V1: Scenario = {
  scenario_id: "normal",
  version: "scenario.normal.v1",
  seed: 42,
};
