import type { Clock } from "../clock.ts";
import { REGION_OF } from "../estimation/observations.ts";
import type { CountryCode, ProviderId } from "../payments/types.ts";
import {
  BREAKER_V1,
  CircuitBreaker,
  type BreakerConfig,
  type BreakerState,
  type Outcome,
  type Transition,
} from "./breaker.ts";

/**
 * Processor health for routing (spec §14 step 15, ADR-031). Keeps a breaker and latency samples
 * per scope — processor account × issuer region, plus the whole account — in process memory.
 * A processor is admitted only if BOTH its region scope and its account scope admit. The
 * account-wide breaker opens only when failures come from at least two regions; a single-region
 * incident is left to that region's breaker so healthy regions keep their traffic.
 * Breakers gate NEW authorizations only; verification, capture, cancel and webhooks never ask.
 */
export interface HealthScope {
  processor_id: ProviderId;
  account_id: string;
  region: string; // "*" = account-wide
}
export const scopeKey = (s: HealthScope) => `${s.account_id}|${s.region}`;

export interface HealthCheck {
  allowed: boolean;
  /** Scope keys that would take a probe slot if this processor is chosen. */
  probes: string[];
  blocked_by: { scope: string; state: BreakerState; reason: string } | null;
  states: Record<string, BreakerState>;
  ramp_fraction: number | null;
}

export interface BreakerEvent extends HealthScope {
  scope: string;
  config_version: string;
  from: BreakerState;
  to: BreakerState;
  reason: Transition["reason"];
  window: Transition["window"];
  cooldown_ms: number;
  occurred_at: string;
}

export interface ScopeSnapshot extends HealthScope {
  scope: string;
  state: BreakerState;
  ramp_fraction: number | null;
  window: Transition["window"];
  error_rate: number | null;
  latency_ms: { p50: number | null; p95: number | null; p99: number | null; n: number };
}

export interface MinuteAggregate extends HealthScope {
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

/** Nearest-rank percentile over a sorted copy. */
export function percentile(values: number[], q: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]!;
}

interface ScopeState {
  scope: HealthScope;
  breaker: CircuitBreaker;
  latencies: Array<[number, number]>; // [at_ms, latency_ms]
  minute: Map<
    string,
    {
      requests: number;
      technical: number;
      timeouts: number;
      issuer_declines: number;
      lat: number[];
    }
  >;
}

export class HealthMonitor {
  private readonly scopes = new Map<string, ScopeState>();
  private readonly pendingEvents: BreakerEvent[] = [];

  constructor(
    private readonly clock: Clock,
    readonly config: BreakerConfig = BREAKER_V1,
    private readonly accountOf: (p: ProviderId) => string = (p) => p,
  ) {}

  private scopesFor(processor: ProviderId, country: CountryCode): ScopeState[] {
    const account = this.accountOf(processor);
    return [REGION_OF[country], "*"].map((region) => {
      const s: HealthScope = { processor_id: processor, account_id: account, region };
      const k = scopeKey(s);
      let st = this.scopes.get(k);
      if (!st) {
        const canOpen =
          region === "*"
            ? (now: number) => this.regionsFailing(account, now) >= 2 // broad incident only
            : undefined;
        st = {
          scope: s,
          breaker: new CircuitBreaker(this.config, canOpen),
          latencies: [],
          minute: new Map(),
        };
        this.scopes.set(k, st);
      }
      return st;
    });
  }

  private emit(st: ScopeState, t: Transition | null) {
    if (!t) return;
    this.pendingEvents.push({
      ...st.scope,
      scope: scopeKey(st.scope),
      config_version: this.config.version,
      from: t.from,
      to: t.to,
      reason: t.reason,
      window: t.window,
      cooldown_ms: t.cooldown_ms,
      occurred_at: new Date(t.at_ms).toISOString(),
    });
  }

  private regionsFailing(account: string, now: number): number {
    let n = 0;
    for (const st of this.scopes.values())
      if (
        st.scope.account_id === account &&
        st.scope.region !== "*" &&
        st.breaker.window(now).failures > 0
      )
        n++;
    return n;
  }

  check(processor: ProviderId, country: CountryCode, paymentId: string): HealthCheck {
    const now = this.clock.now().getTime();
    const out: HealthCheck = {
      allowed: true,
      probes: [],
      blocked_by: null,
      states: {},
      ramp_fraction: null,
    };
    for (const st of this.scopesFor(processor, country)) {
      this.emit(st, st.breaker.tick(now));
      const a = st.breaker.check(now, paymentId);
      const k = scopeKey(st.scope);
      out.states[k] = st.breaker.state;
      if (a.ramp_fraction !== null)
        out.ramp_fraction = Math.min(out.ramp_fraction ?? 1, a.ramp_fraction);
      if (!a.allowed) {
        out.allowed = false;
        out.blocked_by ??= { scope: k, state: st.breaker.state, reason: a.reason };
      } else if (a.probe) out.probes.push(k);
    }
    if (!out.allowed) out.probes = [];
    return out;
  }

  /** Reserve probe slots for a chosen processor (synchronously after `check`). */
  startProbes(probes: string[]): void {
    const now = this.clock.now().getTime();
    for (const k of probes) this.scopes.get(k)?.breaker.startProbe(now);
  }

  record(
    processor: ProviderId,
    country: CountryCode,
    outcome: Outcome,
    latencyMs: number | null,
    probes: string[] = [],
  ): void {
    const now = this.clock.now().getTime();
    const minute = new Date(now - (now % 60_000)).toISOString();
    for (const st of this.scopesFor(processor, country)) {
      const k = scopeKey(st.scope);
      this.emit(st, st.breaker.record(now, outcome, probes.includes(k)));
      if (latencyMs !== null) {
        st.latencies.push([now, latencyMs]);
        st.latencies = st.latencies.filter(([t]) => now - t < this.config.window_ms);
      }
      const m = st.minute.get(minute) ?? {
        requests: 0,
        technical: 0,
        timeouts: 0,
        issuer_declines: 0,
        lat: [],
      };
      m.requests += 1;
      if (outcome === "technical") m.technical += 1;
      if (outcome === "timeout") m.timeouts += 1;
      if (outcome === "issuer_decline") m.issuer_declines += 1;
      if (latencyMs !== null) m.lat.push(latencyMs);
      st.minute.set(minute, m);
    }
  }

  /** Advance timers on every scope (scheduler). */
  tick(): void {
    const now = this.clock.now().getTime();
    for (const st of this.scopes.values()) this.emit(st, st.breaker.tick(now));
  }

  /** Breaker transitions since the last drain (to persist). */
  drainEvents(): BreakerEvent[] {
    return this.pendingEvents.splice(0);
  }

  /** Completed minutes (before the current one) since the last drain. */
  drainMinutes(): MinuteAggregate[] {
    const now = this.clock.now().getTime();
    const current = new Date(now - (now % 60_000)).toISOString();
    const out: MinuteAggregate[] = [];
    for (const st of this.scopes.values()) {
      for (const [minute, m] of st.minute) {
        if (minute >= current) continue;
        out.push({
          ...st.scope,
          scope: scopeKey(st.scope),
          minute,
          requests: m.requests,
          technical: m.technical,
          timeouts: m.timeouts,
          issuer_declines: m.issuer_declines,
          p50_ms: percentile(m.lat, 0.5),
          p95_ms: percentile(m.lat, 0.95),
          p99_ms: percentile(m.lat, 0.99),
        });
        st.minute.delete(minute);
      }
    }
    return out.sort((a, b) => a.minute.localeCompare(b.minute) || a.scope.localeCompare(b.scope));
  }

  snapshot(): ScopeSnapshot[] {
    const now = this.clock.now().getTime();
    return [...this.scopes.values()]
      .map((st) => {
        st.breaker.tick(now);
        const w = st.breaker.window(now);
        const lat = st.latencies.filter(([t]) => now - t < this.config.window_ms).map(([, l]) => l);
        return {
          ...st.scope,
          scope: scopeKey(st.scope),
          state: st.breaker.state,
          ramp_fraction: st.breaker.rampFraction(now),
          window: w,
          error_rate: w.requests ? w.failures / w.requests : null,
          latency_ms: {
            p50: percentile(lat, 0.5),
            p95: percentile(lat, 0.95),
            p99: percentile(lat, 0.99),
            n: lat.length,
          },
        };
      })
      .sort((a, b) => a.scope.localeCompare(b.scope));
  }
}
