import Link from "next/link";
import { ErrorState } from "../../_components/Kpi.tsx";
import { Shell } from "../../_components/Shell.tsx";
import { fmtMoney, fmtMs, fmtPct, fmtTime, PSP_LABEL, STATUS_TONE } from "../../_lib/format.ts";
import { apiGet, getMe, UiApiError } from "../../../server/ui-api.ts";

export const dynamic = "force-dynamic";

type Timed = { at: string; t_ms: number };
interface Candidate {
  rank: number;
  processor: string;
  predicted_approval: number;
  interval_90: [number, number];
  evidence: { successes: number; trials: number; fallback_level: string };
  estimated_fee_minor: number;
  fee_currency: string;
  expected_contribution_reporting_minor: number;
  predicted_latency_ms: number | null;
}
interface Decision extends Timed {
  decision_id: string;
  attempt_id: string | null;
  attempt_context: string;
  strategy: string;
  policy_version: string;
  model_version: string;
  pricing_book: string;
  registry_version: string;
  fx_snapshot_id: string;
  selected_processor: string | null;
  tie_break_rule: string;
  selection_propensity: number;
  candidates: Candidate[];
  excluded: Array<{ processor_id: string; reason: string }>;
  retry: { failed_processor?: string; why?: string } | null;
  health: Record<
    string,
    { allowed: boolean; blocked_by?: { scope: string; reason: string } | null }
  > | null;
}
interface Attempt extends Timed {
  attempt_id: string;
  attempt_index: number;
  attempt_context: string;
  processor_id: string;
  status: string;
  provider_reference: string | null;
  provider_operation_key: string;
  raw_code: string | null;
  normalized_reason: string | null;
  failure_class: string | null;
  latency_ms: number | null;
  estimated_fee_minor: number;
  actual_fee_minor: number | null;
  fee_currency: string;
  updated_at: string;
}
interface Trace {
  payment: {
    payment_id: string;
    order_id: string;
    amount_minor: number;
    currency: string;
    status: string;
    failure_reason: string | null;
    amount_captured_minor: number;
    policy_version: string;
    run_id: string | null;
    created_at: string;
  };
  credential: {
    credential_id: string;
    issuer_id: string;
    issuer_country: string;
    card_network: string;
    funding_type: string;
    token_type: string;
    compatible_providers: string[];
  } | null;
  attempts: Attempt[];
  routing_decisions: Decision[];
  timeline: Array<
    Timed & {
      event_id: string;
      type: string;
      previous_status: string | null;
      new_status: string;
      source: string;
    }
  >;
  provider_events: Array<
    Timed & {
      event_id: string;
      provider_id: string;
      event_type: string;
      sequence: number;
      delivery_count: number;
      processing_status: string;
    }
  >;
  captures: Array<
    Timed & { capture_id: string; amount_minor: number; currency: string; status: string }
  >;
  unresolved: Array<{
    item_id: string;
    status: string;
    checks: number;
    max_checks: number;
    reason: string;
  }>;
  recovered_by_retry: boolean;
  pending_next_action: string | null;
}

const tPlus = (ms: number) => `+${ms.toLocaleString("en-US")} ms`;

export default async function PaymentDetail({ params }: { params: Promise<{ id: string }> }) {
  const me = await getMe();
  const { id } = await params;
  let t: Trace;
  try {
    t = await apiGet<Trace>(`/payments/${encodeURIComponent(id)}/trace`);
  } catch (e) {
    if (!(e instanceof UiApiError)) throw e;
    return (
      <Shell me={me} active="transactions" title="Payment">
        <ErrorState>
          {e.status === 404 ? "No such payment in this workspace." : `${e.code}: ${e.message}`}
        </ErrorState>
      </Shell>
    );
  }
  const p = t.payment;
  const first = t.attempts.find((a) => a.attempt_index === 1);
  const firstFailed = first && first.status === "confirmed_failure";
  return (
    <Shell
      me={me}
      active="transactions"
      title={`Payment ${p.payment_id}`}
      context={
        <Link className="btn ghost" href="/transactions">
          ← Transactions
        </Link>
      }
    >
      <div className="grid cols-2">
        <section className="card">
          <h2>Canonical payment</h2>
          <dl className="kv">
            <dt>Amount</dt>
            <dd>{fmtMoney(p.amount_minor, p.currency)}</dd>
            <dt>Final status</dt>
            <dd>
              <span className={`badge ${STATUS_TONE[p.status] ?? ""}`}>{p.status}</span>
              {p.failure_reason ? <span className="muted"> {p.failure_reason}</span> : null}
            </dd>
            <dt>First attempt</dt>
            <dd>
              {first ? (
                <>
                  {PSP_LABEL[first.processor_id]}:{" "}
                  <span
                    className={`badge ${firstFailed ? "err" : (STATUS_TONE[first.status] ?? "")}`}
                  >
                    {first.status}
                  </span>
                  {t.recovered_by_retry ? (
                    <span className="badge ok" style={{ marginLeft: 6 }}>
                      recovered by retry
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="muted">no attempt (not routed)</span>
              )}
            </dd>
            <dt>Captured</dt>
            <dd>{fmtMoney(p.amount_captured_minor, p.currency)}</dd>
            <dt>Order</dt>
            <dd className="mono">{p.order_id}</dd>
            <dt>Policy</dt>
            <dd className="mono">{p.policy_version}</dd>
            <dt>Run</dt>
            <dd className="mono">{p.run_id ?? "—"}</dd>
            <dt>Created</dt>
            <dd className="mono">{fmtTime(p.created_at)}</dd>
            {t.pending_next_action ? (
              <>
                <dt>Next action</dt>
                <dd>
                  <span className="badge warn">{t.pending_next_action}</span>
                </dd>
              </>
            ) : null}
          </dl>
        </section>
        <section className="card">
          <h2>Credential (synthetic metadata only)</h2>
          {t.credential ? (
            <dl className="kv">
              <dt>Credential</dt>
              <dd className="mono">{t.credential.credential_id}</dd>
              <dt>Issuer</dt>
              <dd>
                <span className="mono">{t.credential.issuer_id}</span> ·{" "}
                {t.credential.issuer_country}
              </dd>
              <dt>Network / funding</dt>
              <dd>
                {t.credential.card_network} · {t.credential.funding_type}
              </dd>
              <dt>Token</dt>
              <dd>{t.credential.token_type}</dd>
              <dt>Compatible with</dt>
              <dd>{t.credential.compatible_providers.map((x) => PSP_LABEL[x]).join(", ")}</dd>
            </dl>
          ) : (
            <p className="muted">Unavailable</p>
          )}
          <p className="muted small">No card number, CVV or expiry exists anywhere in RailIQ.</p>
        </section>
      </div>

      <section className="card">
        <h2>Timeline (actual recorded timings)</h2>
        <ol className="timeline">
          {[
            ...t.timeline.map((e) => ({
              t: e.t_ms,
              key: e.event_id,
              tone:
                e.new_status === "failed"
                  ? "fail"
                  : e.new_status === "unknown" || e.new_status === "requires_action"
                    ? "warn"
                    : "",
              text: (
                <>
                  <strong>
                    {e.previous_status ?? "—"} → {e.new_status}
                  </strong>{" "}
                  <span className="muted small">
                    {e.type} · {e.source}
                  </span>
                </>
              ),
            })),
            ...t.attempts.map((a) => ({
              t: a.t_ms,
              key: a.attempt_id,
              tone:
                a.status === "confirmed_failure" ? "fail" : a.status === "unknown" ? "warn" : "",
              text: (
                <>
                  Attempt {a.attempt_index} ({a.attempt_context}) to{" "}
                  <strong>{PSP_LABEL[a.processor_id]}</strong>:{" "}
                  <span
                    className={`badge ${a.status === "confirmed_failure" ? "err" : (STATUS_TONE[a.status] ?? "")}`}
                  >
                    {a.status}
                  </span>{" "}
                  <span className="muted small">
                    simulated provider latency {fmtMs(a.latency_ms)}
                    {a.normalized_reason ? ` · ${a.normalized_reason}` : ""}
                    {a.raw_code ? ` · raw ${a.raw_code}` : ""}
                  </span>
                </>
              ),
            })),
            ...t.provider_events.map((e) => ({
              t: e.t_ms,
              key: e.event_id,
              tone: e.processing_status === "conflict" ? "warn" : "",
              text: (
                <>
                  Webhook <span className="mono">{e.event_type}</span> from{" "}
                  {PSP_LABEL[e.provider_id]} (seq {e.sequence}, delivered ×{e.delivery_count}):{" "}
                  <span className="badge">{e.processing_status}</span>
                </>
              ),
            })),
            ...t.captures.map((c) => ({
              t: c.t_ms,
              key: c.capture_id,
              tone: c.status === "failed" ? "fail" : "",
              text: (
                <>
                  Capture {fmtMoney(c.amount_minor, c.currency)}:{" "}
                  <span className="badge">{c.status}</span>
                </>
              ),
            })),
          ]
            .sort((a, b) => a.t - b.t)
            .map((x) => (
              <li key={x.key} className={x.tone}>
                <span className="t">{tPlus(x.t)}</span>
                <span className="rail" aria-hidden="true" />
                <span>{x.text}</span>
              </li>
            ))}
        </ol>
        <p className="muted small">
          Times are offsets from payment creation on the recording clock (virtual time for populated
          runs). Provider latency is the simulator&apos;s, not a network measurement.
        </p>
      </section>

      {t.routing_decisions.map((d) => (
        <section className="card" key={d.decision_id}>
          <h2>
            Routing decision · {d.attempt_context === "retry" ? "retry" : "first attempt"}{" "}
            <span className="muted small mono">{tPlus(d.t_ms)}</span>
          </h2>
          <p className="small" style={{ marginTop: 0 }}>
            Strategy <strong>{d.strategy}</strong> selected{" "}
            <strong>{d.selected_processor ? PSP_LABEL[d.selected_processor] : "no route"}</strong> ·
            tie rule <span className="mono">{d.tie_break_rule}</span> · propensity{" "}
            {d.selection_propensity}
            {d.retry?.failed_processor ? (
              <>
                {" "}
                · retry after {PSP_LABEL[d.retry.failed_processor]} ({d.retry.why})
              </>
            ) : null}
          </p>
          {d.candidates.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Rank</th>
                    <th scope="col">Processor</th>
                    <th scope="col" className="num">
                      P(approve) [90% interval]
                    </th>
                    <th scope="col" className="num">
                      Evidence
                    </th>
                    <th scope="col" className="num">
                      Est. fee
                    </th>
                    <th scope="col" className="num">
                      Expected contribution (USD)
                    </th>
                    <th scope="col" className="num">
                      Pred. latency
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.candidates.map((c) => (
                    <tr
                      key={c.processor}
                      style={
                        c.processor === d.selected_processor ? { background: "#f0fdfa" } : undefined
                      }
                    >
                      <td>{c.rank}</td>
                      <td>
                        {PSP_LABEL[c.processor]}{" "}
                        {c.processor === d.selected_processor ? (
                          <span className="badge ok">selected</span>
                        ) : null}
                      </td>
                      <td className="num">
                        {fmtPct(c.predicted_approval)}{" "}
                        <span className="muted small">
                          [{fmtPct(c.interval_90[0])}–{fmtPct(c.interval_90[1])}]
                        </span>
                      </td>
                      <td className="num">
                        {c.evidence.successes}/{c.evidence.trials}{" "}
                        <span className="muted small">{c.evidence.fallback_level}</span>
                      </td>
                      <td className="num">{fmtMoney(c.estimated_fee_minor, c.fee_currency)}</td>
                      <td className="num">
                        {fmtMoney(c.expected_contribution_reporting_minor, "USD")}
                      </td>
                      <td className="num">{fmtMs(c.predicted_latency_ms)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No eligible candidate.</p>
          )}
          {d.excluded.length ? (
            <p className="small">
              Excluded before scoring:{" "}
              {d.excluded.map((x) => (
                <span
                  key={x.processor_id + x.reason}
                  className="badge warn"
                  style={{ marginRight: 6 }}
                >
                  {PSP_LABEL[x.processor_id]}: {x.reason}
                  {x.reason === "health_blocked" && d.health?.[x.processor_id]?.blocked_by
                    ? ` (${d.health[x.processor_id]!.blocked_by!.scope})`
                    : ""}
                </span>
              ))}
            </p>
          ) : null}
          <p className="muted small mono">
            {d.policy_version} · {d.model_version} · {d.pricing_book} · {d.registry_version} ·{" "}
            {d.fx_snapshot_id}
          </p>
        </section>
      ))}

      <section className="card">
        <h2>Attempts and provider references</h2>
        {t.attempts.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Processor</th>
                  <th scope="col">Status</th>
                  <th scope="col">Provider reference</th>
                  <th scope="col">Operation key</th>
                  <th scope="col" className="num">
                    Est. fee
                  </th>
                  <th scope="col" className="num">
                    Actual fee
                  </th>
                </tr>
              </thead>
              <tbody>
                {t.attempts.map((a) => (
                  <tr key={a.attempt_id}>
                    <td>{a.attempt_index}</td>
                    <td>{PSP_LABEL[a.processor_id]}</td>
                    <td>
                      <span className="badge">{a.status}</span>{" "}
                      {a.failure_class ? (
                        <span className="muted small">{a.failure_class}</span>
                      ) : null}
                    </td>
                    <td className="mono">{a.provider_reference ?? "—"}</td>
                    <td className="mono">{a.provider_operation_key}</td>
                    <td className="num">{fmtMoney(a.estimated_fee_minor, a.fee_currency)}</td>
                    <td className="num">
                      {a.actual_fee_minor === null ? (
                        <span className="muted">not reconciled</span>
                      ) : (
                        fmtMoney(a.actual_fee_minor, a.fee_currency)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No authorization was attempted.</p>
        )}
        {t.unresolved.length ? (
          <p className="small">
            Unresolved queue:{" "}
            {t.unresolved.map((u) => (
              <span key={u.item_id} className="badge warn">
                {u.status} · {u.checks}/{u.max_checks} checks · {u.reason}
              </span>
            ))}
          </p>
        ) : null}
      </section>
    </Shell>
  );
}
