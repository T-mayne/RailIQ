import type { CurrencyCode } from "../../lib/money/currency.ts";
import type { CardNetwork, CountryCode, ProviderId } from "../../lib/payments/types.ts";

/**
 * A scenario is versioned configuration of the simulated world's conditions.
 *
 *  - `providers`: static conditions that apply for the whole run.
 *  - `windows`: time-boxed, optionally segment-scoped conditions on the virtual clock
 *    (outage windows, regional degradation, latency spikes, capacity limits, drift).
 *  - `injections`: SIMULATION-ONLY per-payment fault controls (like the Simulator screen's
 *    "timeout after approval" option). They change the hidden world, never RailIQ's code paths.
 *
 * RailIQ (lib/) never sees any of this. It can only observe consequences through the adapter.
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
  /**
   * Additive change to the hidden approval target, in probability units (−0.05 = −5pp).
   * Used for drift and issuer/route degradation. Applied before bounding.
   */
  approval_shift?: number;
  /** Max authorization requests accepted per virtual minute; excess -> processor_unavailable. */
  capacity_per_minute?: number;
  /** Webhook/event delivery behaviour. */
  event_delay_multiplier?: number;
  event_duplicate_rate?: number;
  /** Probability an event is never delivered (RailIQ must fall back to status polling). */
  event_drop_rate?: number;
}

/** Which traffic a window applies to. Omitted fields match everything. */
export interface SegmentScope {
  issuer_country?: CountryCode[];
  currency?: CurrencyCode[];
  card_network?: CardNetwork[];
}

export interface ConditionWindow {
  name: string;
  /** A provider, or "*" for a correlated condition across every provider. */
  provider: ProviderId | "*";
  /** Inclusive start, exclusive end (ISO-8601 UTC, virtual clock). */
  start: string;
  end: string;
  scope?: SegmentScope;
  conditions: ProviderConditions;
}

export interface Scenario {
  scenario_id: string;
  version: string;
  /** Root seed for all hidden outcome draws. */
  seed: number;
  providers?: Partial<Record<ProviderId, ProviderConditions>>;
  windows?: ConditionWindow[];
  /** Per-payment, per-provider injections ("*" = any provider). First delivery only. */
  injections?: Record<string, Partial<Record<ProviderId | "*", Injection>>>;
}

export interface RequestScope {
  issuer_country: CountryCode;
  currency: CurrencyCode;
  card_network: CardNetwork;
}

function scopeMatches(scope: SegmentScope | undefined, request: RequestScope | undefined) {
  if (!scope) return true;
  // A scoped window cannot apply to an unscoped question (e.g. provider-level health).
  if (!request) return false;
  if (scope.issuer_country && !scope.issuer_country.includes(request.issuer_country)) return false;
  if (scope.currency && !scope.currency.includes(request.currency)) return false;
  if (scope.card_network && !scope.card_network.includes(request.card_network)) return false;
  return true;
}

/**
 * Merge static and active windowed conditions for a provider at a time and request scope.
 * Combination rules: booleans OR (outage) / AND (status lookup available); multipliers
 * multiply; approval shifts add; capacities take the minimum; rates and lags take the max.
 */
export function resolveConditions(
  scenario: Scenario,
  provider: ProviderId,
  at: Date,
  request?: RequestScope,
): ProviderConditions {
  const t = at.getTime();
  const parts: ProviderConditions[] = [scenario.providers?.[provider] ?? {}];
  for (const w of scenario.windows ?? []) {
    if (w.provider !== "*" && w.provider !== provider) continue;
    if (t < new Date(w.start).getTime() || t >= new Date(w.end).getTime()) continue;
    if (!scopeMatches(w.scope, request)) continue;
    parts.push(w.conditions);
  }
  const out: ProviderConditions = {};
  const mul = (
    k: "technical_error_multiplier" | "latency_multiplier" | "event_delay_multiplier",
  ) => {
    const vals = parts.map((p) => p[k]).filter((v): v is number => v !== undefined);
    if (vals.length) out[k] = vals.reduce((a, b) => a * b, 1);
  };
  const max = (
    k:
      | "lost_response_rate"
      | "status_visibility_lag_ms"
      | "event_duplicate_rate"
      | "event_drop_rate",
  ) => {
    const vals = parts.map((p) => p[k]).filter((v): v is number => v !== undefined);
    if (vals.length) out[k] = Math.max(...vals);
  };
  mul("technical_error_multiplier");
  mul("latency_multiplier");
  mul("event_delay_multiplier");
  max("lost_response_rate");
  max("status_visibility_lag_ms");
  max("event_duplicate_rate");
  max("event_drop_rate");
  if (parts.some((p) => p.outage)) out.outage = true;
  if (parts.some((p) => p.status_lookup_available === false)) out.status_lookup_available = false;
  const shifts = parts.map((p) => p.approval_shift).filter((v): v is number => v !== undefined);
  if (shifts.length) out.approval_shift = shifts.reduce((a, b) => a + b, 0);
  const caps = parts.map((p) => p.capacity_per_minute).filter((v): v is number => v !== undefined);
  if (caps.length) out.capacity_per_minute = Math.min(...caps);
  return out;
}

export const NORMAL_SCENARIO_V1: Scenario = {
  scenario_id: "normal",
  version: "scenario.normal.v1",
  seed: 42,
};
