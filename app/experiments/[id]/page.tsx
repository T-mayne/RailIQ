import Link from "next/link";
import { notFound } from "next/navigation.js";
import { ErrorState } from "../../_components/Kpi.tsx";
import { Shell } from "../../_components/Shell.tsx";
import { fmtPct, fmtTime } from "../../_lib/format.ts";
import { apiGet, getMe, UiApiError } from "../../../server/ui-api.ts";
import { DiffChart } from "../DiffChart.tsx";
import { RunProgress } from "../RunProgress.tsx";
import { armMean, METRICS, STATUS_BADGE, type ExperimentDetail } from "../shared.ts";

export const dynamic = "force-dynamic";

const TABLE_METRICS = [
  "request_auth_rate",
  "first_attempt_auth_rate",
  "eventual_auth_rate",
  "contribution_per_1000_requests",
  "estimated_fees",
  "effective_fee_rate",
  "unknown_outcome_rate",
  "latency_p50_ms",
  "true_duplicate_requests",
];

export default async function ExperimentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await getMe();
  let e: ExperimentDetail;
  try {
    e = await apiGet<ExperimentDetail>(`/experiments/${encodeURIComponent(id)}`);
  } catch (err) {
    if (err instanceof UiApiError && err.status === 404) notFound();
    if (err instanceof UiApiError)
      return (
        <Shell me={me} active="experiments" title="Experiment">
          <ErrorState>
            {err.message} ({err.status} {err.code})
          </ErrorState>
        </Shell>
      );
    throw err;
  }
  const d = e.definition;
  const armIds = d.arms.map((a) => a.arm_id);
  const label = (armId: string) => d.arms.find((a) => a.arm_id === armId)?.label ?? armId;
  const byMetric = (metric: string) =>
    e.comparisons.filter((c) => c.metric === metric && armIds.includes(c.arm_id));
  const dup = Object.fromEntries(
    armIds.map((a) => [a, armMean(e.arms, a, "true_duplicate_requests") ?? 0]),
  );
  const anyDup = Object.values(dup).some((x) => x > 0);
  const software = e.manifest.software as { commit?: string; dirty?: boolean } | undefined;

  return (
    <Shell
      me={me}
      active="experiments"
      title={e.title}
      context={
        <span className="small">
          <span className={`badge ${STATUS_BADGE[e.status]}`}>{e.status}</span>{" "}
          <span className="badge">{e.kind === "reference" ? "precomputed reference" : "lab"}</span>
        </span>
      }
    >
      <p>
        <Link href="/experiments">← All experiments</Link>
      </p>
      <section className="card" aria-labelledby="setup-h">
        <h3 id="setup-h">Setup</h3>
        <p>{d.question}</p>
        <ul className="small">
          <li>
            Id <span className="mono">{e.experiment_id}</span>
          </li>
          <li>
            Scenario <span className="mono">{d.scenario_id}</span>;{" "}
            {d.population.size.toLocaleString("en-US")} requests per seed from{" "}
            {d.population.start.slice(0, 10)} over {d.population.days} day(s); seeds{" "}
            {d.seeds.join(", ")}
          </li>
          <li>
            Baseline: <strong>{label(d.baseline_arm)}</strong>
          </li>
          <li>
            Started {fmtTime(e.created_at)} by <span className="mono">{e.created_by}</span>
            {e.completed_at ? `; ended ${fmtTime(e.completed_at)}` : ""}
          </li>
          {e.kind === "reference" ? (
            <li>
              Reproduce: <code>npm run experiment -- run {e.experiment_key}</code> (verify with{" "}
              <code>npm run experiment -- verify {e.experiment_key}</code>)
            </li>
          ) : null}
        </ul>
      </section>

      {e.status === "running" ? (
        <RunProgress
          id={e.experiment_id}
          initial={e.progress}
          canCancel={me.permissions.includes("run_experiment")}
        />
      ) : null}
      {e.error ? (
        <p className="state err" role="alert">
          This run ended as <strong>{e.status}</strong>: {e.error}
          {e.arms.length
            ? ` (${e.arms.length} arm × seed results were recorded before it ended).`
            : ""}
        </p>
      ) : null}

      {e.status === "completed" ? (
        <>
          {anyDup ? (
            <p className="callout" role="note">
              <strong>Double charges.</strong> At least one arm authorized the same customer request
              more than once (evaluator count):{" "}
              {armIds
                .filter((a) => dup[a]! > 0)
                .map((a) => `${label(a)}: ${dup[a]!.toFixed(1)} per seed`)
                .join("; ")}
              . Authorization and contribution figures do not subtract this harm.
            </p>
          ) : null}
          <section className="card" aria-labelledby="auth-h">
            <h3 id="auth-h">Authorization uplift</h3>
            <DiffChart
              rows={byMetric("request_auth_rate")}
              labelOf={label}
              format={METRICS.request_auth_rate!.diff}
              caption="Requests authorized, arm − baseline (percentage points)."
            />
          </section>
          <section className="card" aria-labelledby="contrib-h">
            <h3 id="contrib-h">Contribution uplift</h3>
            <DiffChart
              rows={byMetric("contribution_per_1000_requests")}
              labelOf={label}
              format={METRICS.contribution_per_1000_requests!.diff}
              caption="Merchant contribution per 1,000 requests, arm − baseline (captured × margin − all estimated fees)."
            />
            <p className="muted small">
              Authorization uplift and contribution uplift are reported separately: a strategy can
              raise one and lower the other.
            </p>
          </section>
        </>
      ) : null}

      {e.arms.length ? (
        <section className="card" aria-labelledby="arms-h">
          <h3 id="arms-h">Results per arm (mean over seeds)</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  {armIds.map((a) => (
                    <th key={a} scope="col" className="num">
                      {label(a)}
                      {a === d.baseline_arm ? " (baseline)" : ""}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {TABLE_METRICS.map((m) => (
                  <tr key={m}>
                    <th scope="row">{METRICS[m]!.label}</th>
                    {armIds.map((a) => {
                      const v = armMean(e.arms, a, m);
                      return (
                        <td key={a} className="num">
                          {v === null ? "—" : METRICS[m]!.value(v)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {(["psp_a", "psp_b", "psp_c"] as const).map((p) => (
                  <tr key={p}>
                    <th scope="row">
                      Share of attempts: {p.replace("psp_", "PSP ").toUpperCase()}
                    </th>
                    {armIds.map((a) => {
                      const xs = e.arms
                        .filter((r) => r.arm_id === a)
                        .map((r) => r.metrics.traffic_share?.[p])
                        .filter((x): x is number => typeof x === "number");
                      return (
                        <td key={a} className="num">
                          {xs.length ? fmtPct(xs.reduce((s, x) => s + x, 0) / xs.length) : "—"}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {e.comparisons.length ? (
        <section className="card" aria-labelledby="pd-h">
          <h3 id="pd-h">Paired differences against the baseline</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Arm</th>
                  <th scope="col">Metric</th>
                  <th scope="col" className="num">
                    Mean
                  </th>
                  <th scope="col">95% interval</th>
                  <th scope="col">Per seed</th>
                  <th scope="col">Excludes 0</th>
                </tr>
              </thead>
              <tbody>
                {e.comparisons.map((c) => {
                  const f = METRICS[c.metric]?.diff ?? ((x: number) => x.toFixed(4));
                  return (
                    <tr key={`${c.arm_id}:${c.metric}`}>
                      <td>{label(c.arm_id)}</td>
                      <td>{METRICS[c.metric]?.label ?? c.metric}</td>
                      <td className="num">{f(c.diff.mean)}</td>
                      <td>
                        {c.diff.ci95
                          ? `${f(c.diff.ci95[0])} to ${f(c.diff.ci95[1])}`
                          : "— (one seed)"}
                      </td>
                      <td className="small">{c.diff.per_seed.map(f).join(", ")}</td>
                      <td>
                        {c.diff.excludes_zero === null ? "—" : c.diff.excludes_zero ? "yes" : "no"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="card" aria-labelledby="cav-h">
        <h3 id="cav-h">Assumptions and caveats</h3>
        <ul className="small">
          {d.caveats.map((c) => (
            <li key={c}>{c}</li>
          ))}
          {Object.entries((e.manifest.method as Record<string, string>) ?? {}).map(([k, v]) => (
            <li key={k}>
              <strong>{k.replaceAll("_", " ")}:</strong> {v}
            </li>
          ))}
        </ul>
      </section>

      <section className="card" aria-labelledby="man-h">
        <h3 id="man-h">Manifest and exports</h3>
        <p className="small">
          Software <span className="mono">{software?.commit ?? "—"}</span>
          {software?.dirty ? " (uncommitted changes; see source_sha256)" : ""}.{" "}
          <a href={`/api/v1/experiments/${e.experiment_id}/export?format=csv`}>Download CSV</a> ·{" "}
          <a href={`/api/v1/experiments/${e.experiment_id}/export?format=json`}>Download JSON</a>
        </p>
        <details>
          <summary>Full manifest</summary>
          <pre className="mono small">{JSON.stringify(e.manifest, null, 2)}</pre>
        </details>
      </section>
    </Shell>
  );
}
