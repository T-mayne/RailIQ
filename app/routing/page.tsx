import { ErrorState } from "../_components/Kpi.tsx";
import { Shell } from "../_components/Shell.tsx";
import { fmtTime } from "../_lib/format.ts";
import { STRATEGIES } from "../../lib/routing/strategies.ts";
import { apiGet, getMe, UiApiError } from "../../server/ui-api.ts";
import { PolicyWorkbench, type PolicyRow } from "./PolicyWorkbench.tsx";

export const dynamic = "force-dynamic";

interface AuditEntry {
  actor: string;
  action: string;
  entity: string;
  at: string;
}

export default async function Routing() {
  const me = await getMe();
  try {
    const [policies, audit, creds] = await Promise.all([
      apiGet<{ data: PolicyRow[]; effective: PolicyRow; locked_rules: string[] }>(
        "/routing/policies",
      ),
      apiGet<{ data: AuditEntry[] }>("/audit", { limit: "30" }),
      apiGet<{
        data: Array<{
          credential_id: string;
          issuer_country: string;
          card_network: string;
          funding_type: string;
          compatible_providers: string[];
        }>;
      }>("/credentials", { status: "active", limit: "60" }),
    ]);
    return (
      <Shell
        me={me}
        active="routing"
        title="Routing policies"
        context={
          <span className="muted small">
            Effective: <span className="mono">{policies.effective.policy_id}</span> ·{" "}
            {policies.effective.strategy}
          </span>
        }
      >
        <section aria-labelledby="locked-h" className="card">
          <h3 id="locked-h">Always applied (locked)</h3>
          <p className="muted small">
            These rules run before any strategy and no policy can switch them off.
          </p>
          <ul>
            {policies.locked_rules.map((r) => (
              <li key={r}>
                <span aria-hidden="true">🔒</span> {r}
              </li>
            ))}
          </ul>
        </section>

        <PolicyWorkbench
          policies={policies.data}
          effective={policies.effective}
          strategies={[...STRATEGIES]}
          credentials={creds.data}
          permissions={me.permissions}
          publicDemo={me.public_demo}
        />

        <section aria-labelledby="audit-h" className="card">
          <h3 id="audit-h">Audit log</h3>
          <p className="muted small">
            Append-only. Policy drafts, activations, rollbacks and simulation controls in this
            workspace.
          </p>
          {audit.data.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Actor</th>
                    <th scope="col">Action</th>
                    <th scope="col">Entity</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.data.map((a, i) => (
                    <tr key={`${a.at}-${i}`}>
                      <td className="mono">{fmtTime(a.at)}</td>
                      <td className="mono">{a.actor}</td>
                      <td>{a.action}</td>
                      <td className="mono">{a.entity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No audited changes yet.</p>
          )}
        </section>
      </Shell>
    );
  } catch (e) {
    if (!(e instanceof UiApiError)) throw e;
    return (
      <Shell me={me} active="routing" title="Routing policies">
        <ErrorState>{e.message}</ErrorState>
      </Shell>
    );
  }
}
