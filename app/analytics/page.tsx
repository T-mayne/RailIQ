import { BarList, DataTable } from "../_components/Charts.tsx";
import { FilterBar } from "../_components/FilterBar.tsx";
import { ErrorState } from "../_components/Kpi.tsx";
import { Shell } from "../_components/Shell.tsx";
import { pick, qs, toApi, type SearchParams } from "../_lib/filters.ts";
import { fmtInt, fmtMs, fmtPct, fmtUsdMinor, PSP_LABEL, type Rate } from "../_lib/format.ts";
import { apiGet, getMe, UiApiError } from "../../server/ui-api.ts";

export const dynamic = "force-dynamic";

type Ci = { low: number | null; high: number | null };
interface HeatCell {
  country: string;
  processor_id: string;
  attempts: number;
  attempt_approval_rate: Rate;
  ci: Ci;
}
interface Summary {
  summary: Record<string, unknown> & {
    payment_requests: number;
    first_attempt_auth_rate: Rate;
    eventual_auth_rate: Rate;
    attempt_approval_rate: Rate;
    technical_error_rate: Rate;
    unknown_outcome_rate: Rate;
    effective_fee_rate: Rate;
    captured_volume: number;
    estimated_fees: number;
    processor_latency: { p50: number | null; p95: number | null };
  };
}

/** Cells with fewer attempts than this are shown hatched: too few to compare. */
const MIN_CELL = 30;
const PROCESSORS = ["psp_a", "psp_b", "psp_c"];

function heatStyle(c: HeatCell | undefined) {
  if (!c || c.attempts < MIN_CELL || c.attempt_approval_rate.value === null) return undefined;
  // 80% → light, 97% → deep teal. Colour is redundant with the printed value (not the only cue).
  const t = Math.max(0, Math.min(1, (c.attempt_approval_rate.value - 0.8) / 0.17));
  return {
    background: `rgba(13, 148, 136, ${0.08 + t * 0.55})`,
    color: t > 0.65 ? "#fff" : undefined,
  };
}

const COMPARE_ROWS: Array<
  [string, (s: Summary["summary"]) => number | null, (v: number) => string]
> = [
  ["Payment requests", (s) => s.payment_requests, (v) => fmtInt(v)],
  ["First-attempt authorization", (s) => s.first_attempt_auth_rate.value, (v) => fmtPct(v)],
  ["Eventual authorization", (s) => s.eventual_auth_rate.value, (v) => fmtPct(v)],
  ["Attempt approval", (s) => s.attempt_approval_rate.value, (v) => fmtPct(v)],
  ["Technical error rate", (s) => s.technical_error_rate.value, (v) => fmtPct(v, 2)],
  ["Unknown outcomes", (s) => s.unknown_outcome_rate.value, (v) => fmtPct(v, 2)],
  ["Processor latency P50", (s) => s.processor_latency.p50, (v) => fmtMs(v)],
  ["Effective fee rate (modeled)", (s) => s.effective_fee_rate.value, (v) => fmtPct(v, 2)],
];

/** datetime-local value (UTC) → ISO; anything malformed is ignored rather than crashing. */
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const isoOf = (local?: string) =>
  local && LOCAL.test(local) && !Number.isNaN(Date.parse(`${local}:00Z`))
    ? new Date(`${local}:00Z`).toISOString()
    : undefined;

export default async function Analytics({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const me = await getMe();
  const raw = await searchParams;
  const ui = pick(raw);
  const api = toApi(ui);
  const one = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : undefined);
  const cmp = {
    a_from: one("a_from"),
    a_to: one("a_to"),
    b_from: one("b_from"),
    b_to: one("b_to"),
  };
  const comparing = [cmp.a_from, cmp.a_to, cmp.b_from, cmp.b_to].every((v) => isoOf(v));
  try {
    const [runs, heat, declines, procs, fees, latency] = await Promise.all([
      apiGet<{ data: Array<{ run_id: string; label: string; kind: string }> }>("/runs"),
      apiGet<{ rows: HeatCell[]; sample: { payments: number } }>("/analytics/breakdown", {
        ...api,
        by: "heatmap",
      }),
      apiGet<{ rows: Array<{ key: string; attempts: number; failure_class: string }> }>(
        "/analytics/breakdown",
        { ...api, by: "decline_reason" },
      ),
      apiGet<{
        rows: Array<{
          processor_id: string;
          attempts: number;
          attempt_approval_rate: Rate;
          approval_ci: Ci;
        }>;
      }>("/analytics/breakdown", { ...api, by: "processor" }),
      apiGet<{
        rows: Array<{
          processor_id: string;
          currency: string;
          attempts: number;
          estimated_fees: number;
          attempted_volume: number;
          fee_bps: number | null;
        }>;
      }>("/analytics/breakdown", { ...api, by: "fees" }),
      apiGet<{
        rows: Array<{
          processor_id: string;
          attempts: number;
          bins: Array<{ label: string; attempts: number }>;
        }>;
      }>("/analytics/breakdown", { ...api, by: "latency_histogram" }),
    ]);
    const [periodA, periodB] = comparing
      ? await Promise.all([
          apiGet<Summary>("/analytics/summary", {
            ...api,
            from: isoOf(cmp.a_from),
            to: isoOf(cmp.a_to),
          }),
          apiGet<Summary>("/analytics/summary", {
            ...api,
            from: isoOf(cmp.b_from),
            to: isoOf(cmp.b_to),
          }),
        ])
      : [null, null];

    // Heatmap: the 12 issuer countries with the most attempts.
    const totals = new Map<string, number>();
    for (const c of heat.rows) totals.set(c.country, (totals.get(c.country) ?? 0) + c.attempts);
    const countries = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([k]) => k);
    const cell = (country: string, p: string) =>
      heat.rows.find((c) => c.country === country && c.processor_id === p);
    const declineTotal = declines.rows.reduce((t, d) => t + d.attempts, 0);
    const maxBin = Math.max(1, ...latency.rows.flatMap((r) => r.bins.map((b) => b.attempts)));

    return (
      <Shell
        me={me}
        active="analytics"
        title="Analytics"
        context={
          <span className="muted small">
            {fmtInt(heat.sample.payments)} stored payments in the selection
          </span>
        }
      >
        <FilterBar action="/analytics" values={ui} runs={runs.data} />
        <p className="note" role="note">
          <strong>Correlation, not causation.</strong> These views describe what happened to the
          traffic each processor received. Processors saw different issuers, amounts and times, so a
          difference here is not proof that one processor is better. Causal comparisons need the
          controlled experiments of M8.
        </p>

        <section aria-labelledby="heat-h" className="card">
          <h3 id="heat-h">Attempt approval by issuer country × processor</h3>
          <p className="muted small">
            Like-for-like: read across a row to compare processors on the same issuer country. Cells
            show approval, the 95% Wilson interval and the attempt count. Cells under {MIN_CELL}{" "}
            attempts are hatched (too few to compare). Top 12 countries by attempts.
          </p>
          {countries.length ? (
            <div className="table-wrap">
              <table>
                <caption className="sr-only">
                  Attempt approval rate by issuer country (rows) and processor (columns)
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Issuer country</th>
                    {PROCESSORS.map((p) => (
                      <th key={p} scope="col" className="num">
                        {PSP_LABEL[p]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {countries.map((country) => (
                    <tr key={country}>
                      <th scope="row">
                        <a href={`/analytics${qs({ ...ui, country })}`}>{country}</a>
                      </th>
                      {PROCESSORS.map((p) => {
                        const c = cell(country, p);
                        const thin = !c || c.attempts < MIN_CELL;
                        return (
                          <td key={p} className={`heat${thin ? " thin" : ""}`} style={heatStyle(c)}>
                            {c ? (
                              <>
                                {fmtPct(c.attempt_approval_rate.value)}
                                <span className="ci">
                                  {fmtPct(c.ci.low, 0)}–{fmtPct(c.ci.high, 0)} · n=
                                  {fmtInt(c.attempts)}
                                </span>
                              </>
                            ) : (
                              "—"
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="state">No attempts in this selection.</div>
          )}
        </section>

        <div className="grid cols-2">
          <section aria-labelledby="proc-h" className="card">
            <h3 id="proc-h">Attempt approval by processor (all traffic)</h3>
            <p className="muted small">
              Not like-for-like: mixes whatever traffic each processor got. Compare with the
              heatmap.
            </p>
            <BarList
              rows={procs.rows.map((r) => ({
                key: PSP_LABEL[r.processor_id] ?? r.processor_id,
                value: r.attempt_approval_rate.value,
                low: r.approval_ci.low,
                high: r.approval_ci.high,
                n: r.attempts,
              }))}
              format={(v) => fmtPct(v)}
            />
          </section>

          <section aria-labelledby="dec-h" className="card">
            <h3 id="dec-h">Failed attempts by reason</h3>
            <p className="muted small">
              Normalized reasons across processors. Issuer declines are not retried; technical
              failures may fail over once.
            </p>
            <BarList
              rows={declines.rows.map((d) => ({
                key: `${d.key.replaceAll("_", " ")} (${d.failure_class.replace("_", " ")})`,
                value: declineTotal ? d.attempts / declineTotal : null,
                n: d.attempts,
                href: `/transactions${qs({ ...ui, failure_reason: d.key })}`,
              }))}
              format={(v) => fmtPct(v)}
            />
          </section>
        </div>

        <section aria-labelledby="fee-h" className="card">
          <h3 id="fee-h">
            Estimated fees by processor and presentment currency{" "}
            <span className="badge modeled">modeled</span>
          </h3>
          <p className="muted small">
            Pre-call estimates from the synthetic pricing book, in USD at the synthetic FX snapshot.
            Non-USD presentment carries the FX fee, so this is also the FX view. Fee rate here is
            per attempted volume (unlike the Overview&apos;s fees ÷ captured volume).
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Processor</th>
                  <th scope="col">Currency</th>
                  <th scope="col" className="num">
                    Attempts
                  </th>
                  <th scope="col" className="num">
                    Attempted volume
                  </th>
                  <th scope="col" className="num">
                    Estimated fees
                  </th>
                  <th scope="col" className="num">
                    Fee rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {fees.rows.map((f) => (
                  <tr key={`${f.processor_id}-${f.currency}`}>
                    <td>{PSP_LABEL[f.processor_id]}</td>
                    <td>
                      {f.currency}
                      {f.currency !== "USD" ? <span className="badge">FX fee</span> : null}
                    </td>
                    <td className="num">{fmtInt(f.attempts)}</td>
                    <td className="num">{fmtUsdMinor(f.attempted_volume)}</td>
                    <td className="num">{fmtUsdMinor(f.estimated_fees)}</td>
                    <td className="num">
                      {f.fee_bps === null ? "—" : `${(f.fee_bps / 100).toFixed(2)}%`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="lat-h" className="card">
          <h3 id="lat-h">Processor response latency</h3>
          <p className="muted small">
            Recorded latency of every submitted attempt with a response. Responses over 8 s are
            treated as not received (unknown outcome).
          </p>
          <div className="grid cols-3">
            {latency.rows.map((r) => (
              <figure
                key={r.processor_id}
                className="chart"
                aria-labelledby={`lat-${r.processor_id}`}
              >
                <figcaption id={`lat-${r.processor_id}`}>
                  {PSP_LABEL[r.processor_id]} · {fmtInt(r.attempts)} attempts
                </figcaption>
                <svg
                  viewBox="0 0 300 130"
                  width="100%"
                  role="img"
                  aria-label={`Latency histogram for ${PSP_LABEL[r.processor_id]}`}
                >
                  {r.bins.map((b, i) => {
                    const h = (b.attempts / maxBin) * 100;
                    const w = 300 / r.bins.length;
                    return (
                      <g key={b.label}>
                        <rect x={i * w + 2} y={105 - h} width={w - 4} height={h} fill="var(--teal)">
                          <title>{`${b.label}: ${b.attempts}`}</title>
                        </rect>
                        <text x={i * w + w / 2} y={120} textAnchor="middle" fontSize="8">
                          {b.label.split("–")[0]!.replace(" ms", "")}
                        </text>
                      </g>
                    );
                  })}
                </svg>
                <DataTable
                  head={["Bin", "Attempts"]}
                  rows={r.bins.map((b) => [b.label, fmtInt(b.attempts)])}
                />
              </figure>
            ))}
          </div>
        </section>

        <section aria-labelledby="cmp-h" className="card">
          <h3 id="cmp-h">Period comparison</h3>
          <p className="muted small">
            Same filters, two time windows (UTC). Differences between periods are descriptive: mix
            and conditions change over time.
          </p>
          <form className="filters" method="get" action="/analytics" aria-label="Compare periods">
            {Object.entries(ui).map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
            {(["a_from", "a_to", "b_from", "b_to"] as const).map((k) => (
              <label key={k}>
                {k.startsWith("a") ? "Period A" : "Period B"} {k.endsWith("from") ? "from" : "to"}
                <input type="datetime-local" name={k} defaultValue={cmp[k] ?? ""} required />
              </label>
            ))}
            <button className="btn" type="submit">
              Compare
            </button>
          </form>
          {periodA && periodB ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    <th scope="col" className="num">
                      Period A
                    </th>
                    <th scope="col" className="num">
                      Period B
                    </th>
                    <th scope="col" className="num">
                      B − A
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {COMPARE_ROWS.map(([label, get, fmt]) => {
                    const a = get(periodA.summary);
                    const b = get(periodB.summary);
                    return (
                      <tr key={label}>
                        <td>{label}</td>
                        <td className="num">{a === null ? "—" : fmt(a)}</td>
                        <td className="num">{b === null ? "—" : fmt(b)}</td>
                        <td className="num">
                          {a === null || b === null
                            ? "—"
                            : label === "Payment requests" || label.includes("latency")
                              ? `${b - a >= 0 ? "+" : ""}${label.includes("latency") ? fmtMs(b - a) : fmtInt(b - a)}`
                              : `${b - a >= 0 ? "+" : ""}${((b - a) * 100).toFixed(2)} pp`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">Choose two windows to compare.</p>
          )}
        </section>
      </Shell>
    );
  } catch (e) {
    if (!(e instanceof UiApiError)) throw e;
    return (
      <Shell me={me} active="analytics" title="Analytics">
        <ErrorState>{e.message}</ErrorState>
      </Shell>
    );
  }
}
