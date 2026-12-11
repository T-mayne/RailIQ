import Link from "next/link";
import { Empty, ErrorState } from "../_components/Kpi.tsx";
import { Shell } from "../_components/Shell.tsx";
import { fmtTime } from "../_lib/format.ts";
import { apiGet, getMe, UiApiError } from "../../server/ui-api.ts";
import { LabForm, type LabOptions } from "./LabForm.tsx";
import { STATUS_BADGE, type ExperimentSummary } from "./shared.ts";

export const dynamic = "force-dynamic";

function Table({ rows, reference }: { rows: ExperimentSummary[]; reference: boolean }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Experiment</th>
            <th scope="col">Scenario</th>
            <th scope="col" className="num">
              Requests × seeds
            </th>
            <th scope="col">Arms</th>
            <th scope="col">Status</th>
            <th scope="col">{reference ? "Reproduce" : "Started by"}</th>
            <th scope="col">Created</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.experiment_id}>
              <td>
                <Link href={`/experiments/${e.experiment_id}`}>{e.title}</Link>
                <div className="mono small muted">{e.experiment_id}</div>
              </td>
              <td className="mono small">{e.scenario_id}</td>
              <td className="num">
                {e.size?.toLocaleString("en-US")} × {e.seeds?.length}
              </td>
              <td>{e.arms?.length}</td>
              <td>
                <span className={`badge ${STATUS_BADGE[e.status]}`}>{e.status}</span>
              </td>
              <td className="mono small">
                {reference ? `npm run experiment -- run ${e.experiment_key}` : e.created_by}
              </td>
              <td className="small">{fmtTime(e.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function Experiments() {
  const me = await getMe();
  try {
    const [options, list] = await Promise.all([
      apiGet<LabOptions>("/experiments/options"),
      apiGet<{ data: ExperimentSummary[]; running: string | null }>("/experiments"),
    ]);
    const reference = list.data.filter((e) => e.kind === "reference");
    const lab = list.data.filter((e) => e.kind === "lab");
    const canRun = me.permissions.includes("run_experiment");
    return (
      <Shell me={me} active="experiments" title="Experiments">
        <p className="muted">
          Controlled comparisons in the simulated world: the same requests and hidden outcomes for
          every arm, several seeds, paired differences with 95% intervals. Results that do not
          favour RailIQ are kept and shown.
        </p>
        {canRun ? (
          <LabForm options={options} running={list.running} />
        ) : (
          <p className="state" role="note">
            {me.public_demo
              ? "Starting lab runs is disabled in the public demo. The reference experiments below are stored results; `npm run experiment` reproduces them locally."
              : `Your role (${me.role}) can read experiments. Analysts and admins can start lab runs.`}
          </p>
        )}
        <section aria-labelledby="lab-runs-h" className="card">
          <h3 id="lab-runs-h">Lab runs</h3>
          {lab.length ? <Table rows={lab} reference={false} /> : <Empty>No lab runs yet.</Empty>}
        </section>
        <section aria-labelledby="ref-h" className="card">
          <h3 id="ref-h">Reference experiments (precomputed)</h3>
          <p className="muted small">
            Pre-registered experiments A–F run from the CLI at full size. Each one is reproducible
            with the command shown, from the software commit in its manifest.
          </p>
          {reference.length ? (
            <Table rows={reference} reference />
          ) : (
            <Empty>
              No reference experiments stored. Run <code>npm run experiment -- run all</code>.
            </Empty>
          )}
        </section>
      </Shell>
    );
  } catch (e) {
    if (e instanceof UiApiError)
      return (
        <Shell me={me} active="experiments" title="Experiments">
          <ErrorState>
            {e.message} ({e.status} {e.code})
          </ErrorState>
        </Shell>
      );
    throw e;
  }
}
