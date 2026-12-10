import type { CurrencyCode } from "../money/currency.ts";
import { convertMinor, type FxSnapshot } from "../money/fx.ts";
import { REGION_OF } from "../estimation/observations.ts";
import { percentile } from "../health/monitor.ts";
import type { ProviderId } from "../payments/types.ts";
import type { AttemptFact, PaymentFact } from "./facts.ts";
import type { MetricId } from "./definitions.ts";

/**
 * Pure metric computation over payment facts (spec §17). No I/O: the same functions run on
 * memory and Postgres facts, in the API, exports and tests.
 */
export interface AnalyticsContext {
  fx: FxSnapshot;
  reporting_currency: CurrencyCode;
  margin_bps: number;
}

export interface AnalyticsFilter {
  from?: string;
  to?: string;
  run_id?: string;
  /** Keeps payments with an attempt on this processor; attempt metrics count only its attempts. */
  processor?: ProviderId;
  status?: string;
  failure_reason?: string;
  country?: string;
  region?: string;
  network?: string;
  funding_type?: string;
  currency?: string;
  strategy?: string;
  policy_version?: string;
  /** Amount bounds in reporting-currency minor units. */
  min_amount?: number;
  max_amount?: number;
  /** Free-text: payment id or order id prefix. */
  q?: string;
}

export const FILTER_KEYS = [
  "from",
  "to",
  "run_id",
  "processor",
  "status",
  "failure_reason",
  "country",
  "region",
  "network",
  "funding_type",
  "currency",
  "strategy",
  "policy_version",
  "min_amount",
  "max_amount",
  "q",
] as const satisfies ReadonlyArray<keyof AnalyticsFilter>;

export interface RateValue {
  numerator: number;
  denominator: number;
  value: number | null;
}
export interface Percentiles {
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
}
export type MetricValue = number | RateValue | Percentiles | null;

const NOT_ELIGIBLE = new Set(["no_eligible_route", "credential_expired"]);
const PENDING = new Set(["unknown", "requires_action", "routing", "authorizing"]);
const SUBMITTED = (a: AttemptFact) =>
  a.status !== "intent_recorded" && a.status !== "rejected_not_executed";

export const rate = (numerator: number, denominator: number): RateValue => ({
  numerator,
  denominator,
  value: denominator ? numerator / denominator : null,
});

export function percentiles(values: number[]): Percentiles {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return {
    n: v.length,
    p50: percentile(v, 0.5),
    p95: percentile(v, 0.95),
    p99: percentile(v, 0.99),
  };
}

/** Wilson score interval (95%) for a proportion; null bounds when n = 0. */
export function wilson(
  successes: number,
  n: number,
  z = 1.96,
): { low: number | null; high: number | null } {
  if (!n) return { low: null, high: null };
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return {
    low: Math.max(0, (centre - margin) / denom),
    high: Math.min(1, (centre + margin) / denom),
  };
}

export function matches(f: PaymentFact, filter: AnalyticsFilter, ctx: AnalyticsContext): boolean {
  if (filter.from && f.created_at < filter.from) return false;
  if (filter.to && f.created_at >= filter.to) return false;
  if (filter.run_id && f.run_id !== filter.run_id) return false;
  if (filter.processor && !f.attempts.some((a) => a.processor_id === filter.processor))
    return false;
  if (filter.status && f.status !== filter.status) return false;
  if (filter.failure_reason && f.failure_reason !== filter.failure_reason) return false;
  if (filter.country && f.issuer_country !== filter.country) return false;
  if (filter.region && REGION_OF[f.issuer_country] !== filter.region) return false;
  if (filter.network && f.card_network !== filter.network) return false;
  if (filter.funding_type && f.funding_type !== filter.funding_type) return false;
  if (filter.currency && f.currency !== filter.currency) return false;
  if (filter.strategy && f.strategy !== filter.strategy) return false;
  if (filter.policy_version && f.policy_version !== filter.policy_version) return false;
  if (filter.min_amount !== undefined || filter.max_amount !== undefined) {
    const amt = toReporting(f.amount_minor, f.currency, ctx);
    if (filter.min_amount !== undefined && amt < filter.min_amount) return false;
    if (filter.max_amount !== undefined && amt > filter.max_amount) return false;
  }
  if (filter.q && !f.payment_id.startsWith(filter.q) && !f.order_id.startsWith(filter.q))
    return false;
  return true;
}

export function applyFilter(
  facts: PaymentFact[],
  filter: AnalyticsFilter,
  ctx: AnalyticsContext,
): PaymentFact[] {
  return facts.filter((f) => matches(f, filter, ctx));
}

const toReporting = (minor: number, currency: CurrencyCode, ctx: AnalyticsContext) =>
  convertMinor(minor, currency, ctx.reporting_currency, ctx.fx);

const attemptsFor = (f: PaymentFact, filter: AnalyticsFilter) =>
  filter.processor ? f.attempts.filter((a) => a.processor_id === filter.processor) : f.attempts;

/** Predicates shared by metrics and drill-downs: a KPI's drill-down uses exactly its numerator set. */
export const PREDICATES = {
  routed: (f: PaymentFact) => f.attempts.length > 0,
  not_routed: (f: PaymentFact) => f.attempts.length === 0,
  eligible: (f: PaymentFact) =>
    !(f.attempts.length === 0 && NOT_ELIGIBLE.has(f.failure_reason ?? "")),
  authorized: (f: PaymentFact) => f.attempts.some((a) => a.status === "authorized"),
  first_attempt_authorized: (f: PaymentFact) =>
    f.attempts.some((a) => a.attempt_index === 1 && a.status === "authorized"),
  retried: (f: PaymentFact) => f.attempts.some((a) => a.attempt_context === "retry"),
  recovered: (f: PaymentFact) =>
    f.attempts.some((a) => a.attempt_context === "retry" && a.status === "authorized"),
  pending: (f: PaymentFact) => PENDING.has(f.status),
  duplicate: (f: PaymentFact) => f.attempts.filter((a) => a.status === "authorized").length > 1,
  captured: (f: PaymentFact) => f.amount_captured_minor > 0,
  ever_unknown: (f: PaymentFact) => f.ever_unknown,
} as const;
export type DrillPredicate = keyof typeof PREDICATES;

export type Summary = Record<
  Exclude<MetricId, "incremental_contribution" | "fee_variance">,
  MetricValue
> & {
  fee_variance: number | null;
  incremental_contribution: null;
  not_routed_by_reason: Record<string, number>;
  reporting_currency: CurrencyCode;
};

/** All summary metrics for an already-filtered fact set. */
export function summarize(
  facts: PaymentFact[],
  ctx: AnalyticsContext,
  filter: AnalyticsFilter = {},
): Summary {
  const P = PREDICATES;
  const sumAmount = (pred: (f: PaymentFact) => boolean) =>
    facts.filter(pred).reduce((s, f) => s + toReporting(f.amount_minor, f.currency, ctx), 0);
  const requests = facts.length;
  const routed = facts.filter(P.routed);
  const notRoutedByReason: Record<string, number> = {};
  for (const f of facts.filter(P.not_routed))
    notRoutedByReason[f.failure_reason ?? "none"] =
      (notRoutedByReason[f.failure_reason ?? "none"] ?? 0) + 1;
  const authorizedVolume = sumAmount(P.authorized);
  const capturedVolume = facts.reduce(
    (s, f) => s + toReporting(f.amount_captured_minor, f.currency, ctx),
    0,
  );
  const attempts = facts.flatMap((f) => attemptsFor(f, filter)).filter(SUBMITTED);
  const fees = attempts.reduce(
    (s, a) => s + toReporting(a.estimated_fee_minor, a.fee_currency, ctx),
    0,
  );
  const withActual = attempts.filter((a) => a.actual_fee_minor !== null);
  const marginOnCaptured = Math.floor((capturedVolume * ctx.margin_bps + 5_000) / 10_000); // HALF_UP, non-negative
  const firstOutcome = facts
    .filter((f) => f.first_outcome_at)
    .map((f) => Date.parse(f.first_outcome_at!) - Date.parse(f.created_at));
  return {
    reporting_currency: ctx.reporting_currency,
    payment_requests: requests,
    not_routed: requests - routed.length,
    not_routed_by_reason: notRoutedByReason,
    attempted_volume: sumAmount(P.routed),
    authorized_volume: authorizedVolume,
    captured_volume: capturedVolume,
    capture_rate: rate(capturedVolume, authorizedVolume),
    first_attempt_auth_rate: rate(facts.filter(P.first_attempt_authorized).length, routed.length),
    first_attempt_auth_rate_requests: rate(
      facts.filter(P.first_attempt_authorized).length,
      requests,
    ),
    eventual_auth_rate: rate(facts.filter(P.authorized).length, facts.filter(P.eligible).length),
    attempt_approval_rate: rate(
      attempts.filter((a) => a.status === "authorized").length,
      attempts.length,
    ),
    retry_recovery_rate: rate(facts.filter(P.recovered).length, facts.filter(P.retried).length),
    recovered_volume: sumAmount(P.recovered),
    pending_payments: facts.filter(P.pending).length,
    duplicate_auth_rate: rate(facts.filter(P.duplicate).length, requests),
    estimated_fees: fees,
    effective_fee_rate: rate(fees, capturedVolume),
    fee_variance: withActual.length
      ? withActual.reduce(
          (s, a) =>
            s + toReporting(a.actual_fee_minor! - a.estimated_fee_minor, a.fee_currency, ctx),
          0,
        )
      : null,
    technical_error_rate: rate(
      attempts.filter((a) => a.status === "confirmed_failure" && a.failure_class === "technical")
        .length,
      attempts.length,
    ),
    unknown_outcome_rate: rate(facts.filter(P.ever_unknown).length, routed.length),
    processor_latency: percentiles(attempts.map((a) => a.latency_ms ?? NaN)),
    completion_latency: percentiles(firstOutcome),
    contribution: marginOnCaptured - fees,
    incremental_contribution: null,
  };
}

// ------------------------------------------------------------------------------- breakdowns

export const BREAKDOWN_DIMENSIONS = [
  "processor",
  "country",
  "region",
  "network",
  "funding_type",
  "currency",
  "strategy",
  "status",
  "failure_reason",
  "decline_reason",
  "day",
  "hour",
] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

export interface BreakdownRow {
  key: string;
  payments: number;
  first_attempt_auth_rate: RateValue;
  eventual_auth_rate: RateValue;
  authorized_volume: number;
  captured_volume: number;
  /** 95% Wilson interval of first-attempt authorization. */
  first_attempt_ci: { low: number | null; high: number | null };
}

export interface ProcessorRow {
  processor_id: ProviderId;
  attempts: number;
  first_attempt_share: RateValue;
  attempt_approval_rate: RateValue;
  approval_ci: { low: number | null; high: number | null };
  technical_error_rate: RateValue;
  latency: Percentiles;
  estimated_fees: number;
}

const keyOf = (
  f: PaymentFact,
  dim: Exclude<BreakdownDimension, "processor" | "decline_reason">,
): string => {
  switch (dim) {
    case "country":
      return f.issuer_country;
    case "region":
      return REGION_OF[f.issuer_country];
    case "network":
      return f.card_network;
    case "funding_type":
      return f.funding_type;
    case "currency":
      return f.currency;
    case "strategy":
      return f.strategy ?? "none";
    case "status":
      return f.status;
    case "failure_reason":
      return f.failure_reason ?? "none";
    case "day":
      return f.created_at.slice(0, 10);
    case "hour":
      return f.created_at.slice(0, 13) + ":00Z";
  }
};

/** Payment-level breakdown (counts by canonical payment id). */
export function breakdown(
  facts: PaymentFact[],
  dim: Exclude<BreakdownDimension, "processor" | "decline_reason">,
  ctx: AnalyticsContext,
): BreakdownRow[] {
  const groups = new Map<string, PaymentFact[]>();
  for (const f of facts) {
    const k = keyOf(f, dim);
    const g = groups.get(k);
    if (g) g.push(f);
    else groups.set(k, [f]);
  }
  return [...groups.entries()]
    .map(([key, g]) => {
      const s = summarize(g, ctx);
      const fa = s.first_attempt_auth_rate as RateValue;
      return {
        key,
        payments: g.length,
        first_attempt_auth_rate: fa,
        eventual_auth_rate: s.eventual_auth_rate as RateValue,
        authorized_volume: s.authorized_volume as number,
        captured_volume: s.captured_volume as number,
        first_attempt_ci: wilson(fa.numerator, fa.denominator),
      };
    })
    .sort((a, b) =>
      dim === "day" || dim === "hour"
        ? a.key.localeCompare(b.key)
        : b.payments - a.payments || a.key.localeCompare(b.key),
    );
}

/** Attempt-level processor statistics (counted by attempt id). */
export function processorBreakdown(facts: PaymentFact[], ctx: AnalyticsContext): ProcessorRow[] {
  const firsts = facts.flatMap((f) => f.attempts.filter((a) => a.attempt_index === 1));
  const byP = new Map<ProviderId, AttemptFact[]>();
  for (const a of facts.flatMap((f) => f.attempts).filter(SUBMITTED)) {
    const g = byP.get(a.processor_id);
    if (g) g.push(a);
    else byP.set(a.processor_id, [a]);
  }
  return [...byP.entries()]
    .map(([processor_id, g]) => {
      const ok = g.filter((a) => a.status === "authorized").length;
      return {
        processor_id,
        attempts: g.length,
        first_attempt_share: rate(
          firsts.filter((a) => a.processor_id === processor_id).length,
          firsts.length,
        ),
        attempt_approval_rate: rate(ok, g.length),
        approval_ci: wilson(ok, g.length),
        technical_error_rate: rate(
          g.filter((a) => a.status === "confirmed_failure" && a.failure_class === "technical")
            .length,
          g.length,
        ),
        latency: percentiles(g.map((a) => a.latency_ms ?? NaN)),
        estimated_fees: g.reduce(
          (s, a) => s + toReporting(a.estimated_fee_minor, a.fee_currency, ctx),
          0,
        ),
      };
    })
    .sort((a, b) => a.processor_id.localeCompare(b.processor_id));
}

/** Decline reasons of failed attempts (attempt-level, by normalized reason). */
export function declineBreakdown(
  facts: PaymentFact[],
): Array<{ key: string; attempts: number; failure_class: string }> {
  const m = new Map<string, { attempts: number; failure_class: string }>();
  for (const a of facts.flatMap((f) => f.attempts)) {
    if (a.status !== "confirmed_failure") continue;
    const k = a.normalized_reason ?? "unclassified";
    const e = m.get(k) ?? { attempts: 0, failure_class: a.failure_class ?? "unknown" };
    e.attempts++;
    m.set(k, e);
  }
  return [...m.entries()]
    .map(([key, v]) => ({ key, ...v }))
    .sort((a, b) => b.attempts - a.attempts);
}

/** First-attempt traffic share by processor per time bucket (hour or day). */
export function trafficShare(facts: PaymentFact[], bucket: "hour" | "day") {
  const rows = new Map<string, Record<string, number>>();
  for (const f of facts) {
    const k = bucket === "day" ? f.created_at.slice(0, 10) : f.created_at.slice(0, 13) + ":00Z";
    const first = f.attempts.find((a) => a.attempt_index === 1);
    const r = rows.get(k) ?? { total: 0 };
    r.total = (r.total ?? 0) + 1;
    const p = first?.processor_id ?? "not_routed";
    r[p] = (r[p] ?? 0) + 1;
    rows.set(k, r);
  }
  return [...rows.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, r]) => ({ key, ...r }));
}

// ---------------------------------------------------------------- M7b analysis views

/**
 * Attempt approval by issuer country × processor (like-for-like: processors are compared
 * within the same issuer country, which removes country mix from the comparison).
 * Counted by submitted attempt; every cell carries its sample size and a Wilson interval.
 */
export function approvalHeatmap(facts: PaymentFact[]) {
  const cells = new Map<
    string,
    { country: string; processor_id: ProviderId; n: number; ok: number }
  >();
  for (const f of facts)
    for (const a of f.attempts.filter(SUBMITTED)) {
      const k = `${f.issuer_country}|${a.processor_id}`;
      const c = cells.get(k) ?? {
        country: f.issuer_country,
        processor_id: a.processor_id,
        n: 0,
        ok: 0,
      };
      c.n++;
      if (a.status === "authorized") c.ok++;
      cells.set(k, c);
    }
  return [...cells.values()]
    .map((c) => ({
      country: c.country,
      processor_id: c.processor_id,
      attempts: c.n,
      attempt_approval_rate: rate(c.ok, c.n),
      ci: wilson(c.ok, c.n),
    }))
    .sort(
      (a, b) => a.country.localeCompare(b.country) || a.processor_id.localeCompare(b.processor_id),
    );
}

/** Upper bin edges (ms, exclusive) for the processor latency histogram; last bin is open. */
export const LATENCY_BINS_MS = [100, 200, 300, 400, 500, 750, 1000, 2000, 8000] as const;

/** Processor response latency histogram per processor (attempts with a recorded latency). */
export function latencyHistogram(facts: PaymentFact[]) {
  const by = new Map<ProviderId, number[]>();
  for (const a of facts.flatMap((f) => f.attempts))
    if (a.latency_ms !== null && SUBMITTED(a)) {
      const counts = by.get(a.processor_id) ?? new Array(LATENCY_BINS_MS.length + 1).fill(0);
      const i = LATENCY_BINS_MS.findIndex((edge) => a.latency_ms! < edge);
      counts[i === -1 ? LATENCY_BINS_MS.length : i]++;
      by.set(a.processor_id, counts);
    }
  const labels = LATENCY_BINS_MS.map(
    (e, i) => `${i === 0 ? 0 : LATENCY_BINS_MS[i - 1]}–${e} ms`,
  ).concat(`≥ ${LATENCY_BINS_MS.at(-1)} ms`);
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([processor_id, counts]) => ({
      processor_id,
      attempts: counts.reduce((s, n) => s + n, 0),
      bins: counts.map((n, i) => ({ label: labels[i]!, attempts: n })),
    }));
}

/**
 * Estimated fees by processor × presentment currency, in the reporting currency. Non-USD
 * presentment carries the FX fee in the synthetic pricing book, so this doubles as the FX view.
 * Fee bps are against ATTEMPTED volume of the same attempts (not captured volume).
 */
export function feeBreakdown(facts: PaymentFact[], ctx: AnalyticsContext) {
  const m = new Map<
    string,
    { processor_id: ProviderId; currency: string; n: number; fees: number; volume: number }
  >();
  for (const f of facts)
    for (const a of f.attempts.filter(SUBMITTED)) {
      const k = `${a.processor_id}|${f.currency}`;
      const e = m.get(k) ?? {
        processor_id: a.processor_id,
        currency: f.currency,
        n: 0,
        fees: 0,
        volume: 0,
      };
      e.n++;
      e.fees += toReporting(a.estimated_fee_minor, a.fee_currency, ctx);
      e.volume += toReporting(f.amount_minor, f.currency, ctx);
      m.set(k, e);
    }
  return [...m.values()]
    .map((e) => ({
      processor_id: e.processor_id,
      currency: e.currency,
      attempts: e.n,
      estimated_fees: e.fees,
      attempted_volume: e.volume,
      fee_bps: e.volume > 0 ? Math.round((e.fees * 10_000) / e.volume) : null,
    }))
    .sort(
      (a, b) =>
        a.processor_id.localeCompare(b.processor_id) || b.attempted_volume - a.attempted_volume,
    );
}
