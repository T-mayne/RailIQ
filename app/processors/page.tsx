import { FilterBar } from "../_components/FilterBar.tsx";
import { ErrorState } from "../_components/Kpi.tsx";
import { Shell } from "../_components/Shell.tsx";
import { pick, toApi, type SearchParams } from "../_lib/filters.ts";
import {
  fmtInt,
  fmtMs,
  fmtPct,
  fmtTime,
  fmtUsdMinor,
  PSP_LABEL,
  type Rate,
} from "../_lib/format.ts";
import { apiGet, getMe, UiApiError } from "../../server/ui-api.ts";
import { ConditionControls } from "./ConditionControls.tsx";

export const dynamic = "force-dynamic";

interface HealthScope {
  scope: string;
  region: string;
  state: string;
  ramp_fraction: number | null;
  error_rate: number | null;
  window: { requests: number; failures: number };
  latency_ms: { p50: number | null; p95: number | null; n: number };
}
interface ProcessorsResponse {
  versions: { registry: string; pricing_book: string; breaker: string | null };
  health_monitoring: boolean;
  processors: Array<{
    processor_id: string;
    capability: {
      currencies: string[];
      networks: string[];
      token_types: string[];
      supports_authentication: boolean;
    };
    account: {
      account_id: string;
      status: string;
      currencies: string[];
      networks: string[];
      min_amount_usd_minor: number;
      max_amount_usd_minor: number;
      acquiring_country: string;
    } | null;
    pricing: {
      agreement_id: string;
      success_pct_bps: number;
      success_fixed_usd_minor: number;
      cross_border_pct_bps: number;
      fx_pct_bps: number;
      failed_attempt_fixed_usd_minor: number;
      effective_from: string;
    } | null;
    health: HealthScope[];
  }>;
  breaker_events: Array<{
    event_id: string;
    scope: string;
    from: string;
    to: string;
    reason: string;
    occurred_at: string;
  }>;
  simulation: {
    presets: string[];
    active: Array<{ name: string; provider: string; start: string; end: string }>;
    unavailable: Record<string, string>;
  } | null;
  generated_at: string;
}
interface ProcRow {
  processor_id: string;
  attempts: number;
  first_attempt_share: Rate;
  attempt_approval_rate: Rate;
  approval_ci: { low: number | null; high: number | null };
  technical_error_rate: Rate;
  latency: { p50: number | null; p95: number | null; p99: number | null; n: number };
  estimated_fees: number;
}

const STATE_TONE: Record<string, string> = { closed: "ok", half_open: "warn", open: "err" };
const bps = (b: number) => `${(b / 100).toFixed(2)}%`;

export default async function Processors({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const me = await getMe();
  const ui = pick(await searchParams);
  try {
    const [runs, p, stats] = await Promise.all([
      apiGet<{ data: Array<{ run_id: string; label: string; kind: string }> }>("/runs"),
      apiGet<ProcessorsResponse>("/processors"),
      apiGet<{ rows: ProcRow[] }>("/analytics/breakdown", { ...toApi(ui), by: "processor" }),
    ]);
    const statOf = (id: string) => stats.rows.find((r) => r.processor_id === id);
    return (
      <Shell
        me={me}
        active="processors"
        title="Processors"
        context={
          <span className="muted small">
            {p.versions.registry} · {p.versions.pricing_book} · breaker{" "}
            {p.versions.breaker ?? "off"}
          </span>
        }
      >
        <section aria-labelledby="sim-h" className="card">
          <h3 id="sim-h">Simulation controls</h3>
          {p.simulation ? (
            <ConditionControls
              canControl={me.permissions.includes("control_simulation")}
              publicDemo={me.public_demo}
              presets={p.simulation.presets}
              active={p.simulation.active}
              unavailable={p.simulation.unavailable}
            />
          ) : (
            <p className="muted">Simulation controls are not available in this environment.</p>
          )}
        </section>

        <section aria-labelledby="proc-h">
          <h3 id="proc-h">Processor accounts</h3>
          <p className="muted small">
            Configuration is the versioned capability registry and pricing book. Observed figures
            are computed from stored attempts for the selected data (filters below). Live health is
            this server&apos;s in-memory breaker state for current traffic.
          </p>
          <FilterBar action="/processors" values={ui} runs={runs.data} compact />
          <div className="grid cols-3">
            {p.processors.map((x) => {
              const s = statOf(x.processor_id);
              const account = x.health.find((h) => h.region === "*");
              return (
                <article
                  key={x.processor_id}
                  className="card"
                  aria-labelledby={`p-${x.processor_id}`}
                >
                  <h4 id={`p-${x.processor_id}`}>
                    {PSP_LABEL[x.processor_id]}{" "}
                    <span className={`badge ${STATE_TONE[account?.state ?? "closed"] ?? ""}`}>
                      {account ? account.state.replace("_", " ") : "no traffic yet"}
                    </span>
                  </h4>
                  <dl className="kv">
                    <dt>Account</dt>
                    <dd className="mono">{x.account?.account_id ?? "—"}</dd>
                    <dt>Currencies</dt>
                    <dd>{x.account?.currencies.join(", ")}</dd>
                    <dt>Networks</dt>
                    <dd>{x.account?.networks.join(", ")}</dd>
                    <dt>Limits</dt>
                    <dd>
                      {fmtUsdMinor(x.account?.min_amount_usd_minor, true)} –{" "}
                      {fmtUsdMinor(x.account?.max_amount_usd_minor)}
                    </dd>
                    <dt>Pricing</dt>
                    <dd>
                      {x.pricing
                        ? `${bps(x.pricing.success_pct_bps)} + ${fmtUsdMinor(x.pricing.success_fixed_usd_minor, true)}; cross-border +${bps(x.pricing.cross_border_pct_bps)}; FX +${bps(x.pricing.fx_pct_bps)}; failed ${fmtUsdMinor(x.pricing.failed_attempt_fixed_usd_minor, true)}`
                        : "—"}
                      <span className="badge modeled">hypothetical</span>
                    </dd>
                  </dl>
                  <h5>Observed (stored attempts)</h5>
                  {s ? (
                    <dl className="kv">
                      <dt>Attempts</dt>
                      <dd>{fmtInt(s.attempts)}</dd>
                      <dt>First-attempt share</dt>
                      <dd>{fmtPct(s.first_attempt_share.value)}</dd>
                      <dt>Attempt approval</dt>
                      <dd>
                        {fmtPct(s.attempt_approval_rate.value)}{" "}
                        <span className="muted small">
                          (95% CI {fmtPct(s.approval_ci.low)}–{fmtPct(s.approval_ci.high)})
                        </span>
                      </dd>
                      <dt>Technical errors</dt>
                      <dd>{fmtPct(s.technical_error_rate.value, 2)}</dd>
                      <dt>Latency P50 / P95</dt>
                      <dd>
                        {fmtMs(s.latency.p50)} / {fmtMs(s.latency.p95)}
                      </dd>
                    </dl>
                  ) : (
                    <p className="muted small">No attempts in the selected data.</p>
                  )}
                  <h5>Live health (60 s window)</h5>
                  {x.health.length ? (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">Scope</th>
                            <th scope="col">State</th>
                            <th scope="col" className="num">
                              Req
                            </th>
                            <th scope="col" className="num">
                              Errors
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {x.health.map((h) => (
                            <tr key={h.scope}>
                              <td>{h.region === "*" ? "all regions" : h.region}</td>
                              <td>
                                <span className={`badge ${STATE_TONE[h.state] ?? ""}`}>
                                  {h.state.replace("_", " ")}
                                  {h.ramp_fraction !== null
                                    ? ` @${fmtPct(h.ramp_fraction, 0)}`
                                    : ""}
                                </span>
                              </td>
                              <td className="num">{fmtInt(h.window.requests)}</td>
                              <td className="num">{fmtPct(h.error_rate)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="muted small">No live traffic in the last minute.</p>
                  )}
                </article>
              );
            })}
          </div>
        </section>

        <section aria-labelledby="inc-h" className="card">
          <h3 id="inc-h">Breaker incident log</h3>
          {p.breaker_events.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Scope</th>
                    <th scope="col">Transition</th>
                    <th scope="col">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {p.breaker_events.map((e) => (
                    <tr key={e.event_id}>
                      <td className="mono">{fmtTime(e.occurred_at)}</td>
                      <td className="mono">{e.scope}</td>
                      <td>
                        {e.from.replace("_", " ")} → {e.to.replace("_", " ")}
                      </td>
                      <td>{e.reason.replaceAll("_", " ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No breaker transitions recorded.</p>
          )}
        </section>
      </Shell>
    );
  } catch (e) {
    if (!(e instanceof UiApiError)) throw e;
    return (
      <Shell me={me} active="processors" title="Processors">
        <ErrorState>{e.message}</ErrorState>
      </Shell>
    );
  }
}
