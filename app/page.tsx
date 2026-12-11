import { BarList, LineChart, ShareChart } from "./_components/Charts.tsx";
import { FilterBar } from "./_components/FilterBar.tsx";
import { ErrorState, Kpi } from "./_components/Kpi.tsx";
import { RoiCalculator } from "./_components/RoiCalculator.tsx";
import { Shell } from "./_components/Shell.tsx";
import { pick, qs, toApi, type SearchParams } from "./_lib/filters.ts";
import {
  fmtCompactUsdMinor,
  fmtInt,
  fmtMs,
  fmtPct,
  fmtUsdMinor,
  PSP_LABEL,
  rateSub,
  type Rate,
} from "./_lib/format.ts";
import { apiGet, getMe, UiApiError } from "../server/ui-api.ts";

export const dynamic = "force-dynamic";

interface Pct {
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
}
interface SummaryResponse {
  sample: { payments: number };
  summary: Record<string, unknown> & {
    payment_requests: number;
    not_routed: number;
    not_routed_by_reason: Record<string, number>;
    attempted_volume: number;
    authorized_volume: number;
    captured_volume: number;
    capture_rate: Rate;
    first_attempt_auth_rate: Rate;
    first_attempt_auth_rate_requests: Rate;
    eventual_auth_rate: Rate;
    attempt_approval_rate: Rate;
    retry_recovery_rate: Rate;
    recovered_volume: number;
    pending_payments: number;
    duplicate_auth_rate: Rate;
    estimated_fees: number;
    effective_fee_rate: Rate;
    fee_variance: number | null;
    technical_error_rate: Rate;
    unknown_outcome_rate: Rate;
    processor_latency: Pct;
    completion_latency: Pct;
    contribution: number;
  };
  unresolved_scope_wide: { open: number; exhausted: number; oldest_open_age_ms: number | null };
  duplicates_scope_wide: {
    prevented: Record<string, number>;
    actual: { payments_multi_authorized: number };
  };
  generated_at: string;
}
interface Row {
  key: string;
  payments: number;
  first_attempt_auth_rate: Rate;
  first_attempt_ci: { low: number | null; high: number | null };
}
interface ProcRow {
  processor_id: string;
  attempts: number;
  first_attempt_share: Rate;
  attempt_approval_rate: Rate;
  approval_ci: { low: number | null; high: number | null };
  technical_error_rate: Rate;
  latency: Pct;
  estimated_fees: number;
}

interface NorthStar {
  experiment_id: string;
  arm_label: string;
  baseline_label: string;
  mean: number;
  ci95: [number, number] | null;
  is_baseline: boolean;
}

/**
 * North star (spec §02/§17): incremental contribution per 1,000 requests vs a comparable
 * baseline. Only a completed controlled experiment can supply it, so it comes from the stored
 * reference experiment A for the strategy the effective policy uses, labelled with its id.
 */
async function northStar(strategy: string): Promise<NorthStar | null> {
  const list = await apiGet<{
    data: Array<{ experiment_id: string; experiment_key: string; status: string }>;
  }>("/experiments", { kind: "reference" });
  const a = list.data.find((e) => e.experiment_key === "a_baseline" && e.status === "completed");
  if (!a) return null;
  const d = await apiGet<{
    definition: {
      baseline_arm: string;
      arms: Array<{ arm_id: string; label: string; strategy: string }>;
    };
    comparisons: Array<{
      arm_id: string;
      metric: string;
      diff: { mean: number; ci95: [number, number] | null };
    }>;
  }>(`/experiments/${a.experiment_id}`);
  const baseline = d.definition.arms.find((x) => x.arm_id === d.definition.baseline_arm)!;
  const arm = d.definition.arms.find((x) => x.strategy === strategy);
  if (!arm) return null;
  if (arm.arm_id === baseline.arm_id)
    return {
      experiment_id: a.experiment_id,
      arm_label: arm.label,
      baseline_label: baseline.label,
      mean: 0,
      ci95: null,
      is_baseline: true,
    };
  const c = d.comparisons.find(
    (x) => x.arm_id === arm.arm_id && x.metric === "contribution_per_1000_requests",
  );
  if (!c) return null;
  return {
    experiment_id: a.experiment_id,
    arm_label: arm.label,
    baseline_label: baseline.label,
    mean: c.diff.mean,
    ci95: c.diff.ci95,
    is_baseline: false,
  };
}

const signedUsd = (minor: number) =>
  `${minor >= 0 ? "+" : "−"}${fmtUsdMinor(Math.round(Math.abs(minor)))}`;

export default async function Overview({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const me = await getMe();
  const ui = pick(await searchParams);
  const api = toApi(ui);
  const drill = (d?: string, extra: Record<string, string> = {}) =>
    `/transactions${qs({ ...ui, ...extra, drill: d })}`;
  try {
    const [runs, s, days, region, procs] = await Promise.all([
      apiGet<{ data: Array<{ run_id: string; label: string; kind: string }> }>("/runs"),
      apiGet<SummaryResponse>("/analytics/summary", api),
      apiGet<{ rows: Row[] }>("/analytics/breakdown", { ...api, by: "day" }),
      apiGet<{ rows: Row[] }>("/analytics/breakdown", { ...api, by: "region" }),
      apiGet<{ rows: ProcRow[] }>("/analytics/breakdown", { ...api, by: "processor" }),
    ]);
    const bucket = days.rows.length <= 3 ? "hour" : "day";
    const [series, traffic] = await Promise.all([
      bucket === "hour"
        ? apiGet<{ rows: Row[] }>("/analytics/breakdown", { ...api, by: "hour" })
        : Promise.resolve(days),
      apiGet<{ rows: Array<Record<string, number | string>> }>("/analytics/breakdown", {
        ...api,
        by: bucket === "hour" ? "traffic_hour" : "traffic_day",
      }),
    ]);
    const policies = await apiGet<{ effective: { strategy: string } }>("/routing/policies");
    const ns = await northStar(policies.effective.strategy);
    const m = s.summary;
    const empty = m.payment_requests === 0;
    return (
      <Shell
        me={me}
        active="overview"
        title="Overview"
        context={
          <span className="muted small">
            Computed {s.generated_at.slice(0, 19)}Z from {fmtInt(s.sample.payments)} stored payments
          </span>
        }
      >
        <FilterBar action="/" values={ui} runs={runs.data} />
        {empty ? (
          <div className="state">
            No payments match these filters. Generate synthetic traffic with{" "}
            <code>npm run populate</code>, or create payments through the API.
          </div>
        ) : (
          <>
            <section aria-labelledby="k-h">
              <h3 id="k-h">Volume and authorization</h3>
              <div className="kpis">
                <Kpi
                  label="Payment requests"
                  value={fmtInt(m.payment_requests)}
                  sub={`${fmtInt(m.not_routed)} not routed`}
                  href={drill()}
                />
                <Kpi
                  label="Attempted volume"
                  value={fmtCompactUsdMinor(m.attempted_volume)}
                  sub="USD at synthetic FX"
                  href={drill("routed")}
                />
                <Kpi
                  label="Authorized volume"
                  value={fmtCompactUsdMinor(m.authorized_volume)}
                  href={drill("authorized")}
                />
                <Kpi
                  label="Captured volume"
                  value={fmtCompactUsdMinor(m.captured_volume)}
                  sub={`capture rate ${fmtPct(m.capture_rate.value)}`}
                  href={drill("captured")}
                />
                <Kpi
                  label="First-attempt authorization"
                  value={fmtPct(m.first_attempt_auth_rate.value)}
                  sub={`${rateSub(m.first_attempt_auth_rate)} · per request ${fmtPct(m.first_attempt_auth_rate_requests.value)}`}
                  href={drill("first_attempt_authorized")}
                />
                <Kpi
                  label="Eventual authorization"
                  value={fmtPct(m.eventual_auth_rate.value)}
                  sub={rateSub(m.eventual_auth_rate)}
                  href={drill("authorized")}
                />
                <Kpi
                  label="Recovered by retry"
                  value={fmtCompactUsdMinor(m.recovered_volume)}
                  sub={`${rateSub(m.retry_recovery_rate)} retried payments recovered · not guaranteed incremental`}
                  href={drill("recovered")}
                />
                <Kpi
                  label="Attempt approval"
                  value={fmtPct(m.attempt_approval_rate.value)}
                  sub={`${rateSub(m.attempt_approval_rate)} attempts`}
                />
              </div>
            </section>
            <section aria-labelledby="e-h">
              <h3 id="e-h">Economics</h3>
              <div className="kpis">
                <Kpi
                  label="Merchant contribution"
                  modeled
                  value={fmtCompactUsdMinor(m.contribution)}
                  sub="captured × margin − estimated fees"
                />
                <Kpi
                  label="Incremental contribution / 1,000 requests"
                  modeled
                  value={ns ? (ns.is_baseline ? "baseline" : signedUsd(ns.mean)) : "—"}
                  href={ns ? `/experiments/${ns.experiment_id}` : "/experiments"}
                  title="North star: from a completed controlled experiment, not from the traffic above"
                  sub={
                    ns
                      ? ns.is_baseline
                        ? `The active strategy is the baseline of ${ns.experiment_id}`
                        : `${ns.arm_label} vs ${ns.baseline_label}${ns.ci95 ? ` (95% CI ${signedUsd(ns.ci95[0])} to ${signedUsd(ns.ci95[1])})` : ""} · simulated experiment ${ns.experiment_id}`
                      : "Unavailable: no completed experiment covers the active strategy"
                  }
                />
                <Kpi
                  label="Processing fees"
                  modeled
                  value={fmtCompactUsdMinor(m.estimated_fees)}
                  sub="pre-call estimates, all submitted attempts"
                />
                <Kpi
                  label="Effective fee rate"
                  modeled
                  value={fmtPct(m.effective_fee_rate.value, 2)}
                  sub="all attempt fees ÷ captured volume (incl. declined, uncaptured)"
                />
                <Kpi
                  label="Fee variance"
                  value={m.fee_variance === null ? "—" : fmtUsdMinor(m.fee_variance)}
                  sub="unavailable until actual fees exist (M12)"
                />
              </div>
            </section>
            <section aria-labelledby="r-h">
              <h3 id="r-h">Reliability and integrity</h3>
              <div className="kpis">
                <Kpi
                  label="Technical error rate"
                  value={fmtPct(m.technical_error_rate.value, 2)}
                  sub={`${rateSub(m.technical_error_rate)} attempts`}
                />
                <Kpi
                  label="Unknown outcomes"
                  value={fmtPct(m.unknown_outcome_rate.value, 2)}
                  sub={`${rateSub(m.unknown_outcome_rate)} payments · verified, never failed over`}
                  href={drill("ever_unknown")}
                />
                <Kpi
                  label="Pending now"
                  value={fmtInt(m.pending_payments)}
                  sub={`unresolved queue: ${s.unresolved_scope_wide.open} open, ${s.unresolved_scope_wide.exhausted} for review`}
                  href={drill("pending")}
                />
                <Kpi
                  label="Duplicate authorizations"
                  value={fmtInt(m.duplicate_auth_rate.numerator)}
                  sub={`must be 0 · ${fmtInt(s.duplicates_scope_wide.prevented.idempotent_replay ?? 0)} replays prevented (workspace)`}
                  href={drill("duplicate")}
                />
                <Kpi
                  label="Processor latency P50 / P95"
                  value={`${fmtMs(m.processor_latency.p50)}`}
                  sub={`P95 ${fmtMs(m.processor_latency.p95)} · P99 ${fmtMs(m.processor_latency.p99)}`}
                />
                <Kpi
                  label="Completion latency P50 / P95"
                  value={`${fmtMs(m.completion_latency.p50)}`}
                  sub={`P95 ${fmtMs(m.completion_latency.p95)} · incl. retries`}
                />
              </div>
            </section>
            <div className="grid cols-2">
              <section className="card">
                <h2>First-attempt authorization by {bucket}</h2>
                <LineChart
                  id="auth-series"
                  title={`First-attempt authorization rate by ${bucket}`}
                  points={series.rows.map((r) => ({
                    key: bucket === "hour" ? r.key.slice(11, 16) : r.key.slice(5),
                    value: r.first_attempt_auth_rate.value,
                    n: r.payments,
                  }))}
                  format={(v) => fmtPct(v, 0)}
                  yMax={1}
                />
              </section>
              <section className="card">
                <h2>First-attempt traffic share by {bucket}</h2>
                <ShareChart
                  id="traffic"
                  title={`First-attempt traffic share by processor per ${bucket}`}
                  rows={traffic.rows}
                  keys={["psp_a", "psp_b", "psp_c", "not_routed"]}
                />
              </section>
            </div>
            <div className="grid cols-2">
              <section className="card">
                <h2>First-attempt authorization by issuer region</h2>
                <BarList
                  rows={region.rows.map((r) => ({
                    key: r.key,
                    value: r.first_attempt_auth_rate.value,
                    low: r.first_attempt_ci.low,
                    high: r.first_attempt_ci.high,
                    n: r.payments,
                    href: drill(undefined, { region: r.key }),
                  }))}
                  format={(v) => fmtPct(v)}
                />
                <p className="muted small">
                  Differences between segments are correlations, not causes: mix, issuers and
                  amounts differ.
                </p>
              </section>
              <section className="card">
                <h2>Processors</h2>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Processor</th>
                        <th scope="col" className="num">
                          First-attempt share
                        </th>
                        <th scope="col" className="num">
                          Attempt approval (95% CI)
                        </th>
                        <th scope="col" className="num">
                          Tech errors
                        </th>
                        <th scope="col" className="num">
                          P50 / P95
                        </th>
                        <th scope="col" className="num">
                          Attempts
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {procs.rows.map((p) => (
                        <tr key={p.processor_id}>
                          <td>
                            <a href={drill(undefined, { processor: p.processor_id })}>
                              {PSP_LABEL[p.processor_id]}
                            </a>
                          </td>
                          <td className="num">{fmtPct(p.first_attempt_share.value)}</td>
                          <td className="num">
                            {fmtPct(p.attempt_approval_rate.value)}{" "}
                            <span className="muted small">
                              ({fmtPct(p.approval_ci.low)}–{fmtPct(p.approval_ci.high)})
                            </span>
                          </td>
                          <td className="num">{fmtPct(p.technical_error_rate.value, 2)}</td>
                          <td className="num">
                            {fmtMs(p.latency.p50)} / {fmtMs(p.latency.p95)}
                          </td>
                          <td className="num">{fmtInt(p.attempts)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="muted small">
                  Live breaker state and incident log arrive with the Processors screen (M7b).
                </p>
              </section>
            </div>
          </>
        )}
        <RoiCalculator />
      </Shell>
    );
  } catch (e) {
    if (!(e instanceof UiApiError)) throw e; // includes Next.js redirects
    return (
      <Shell me={me} active="overview" title="Overview">
        <ErrorState>
          {e instanceof UiApiError ? `${e.code}: ${e.message}` : "Could not load analytics."}
        </ErrorState>
      </Shell>
    );
  }
}
