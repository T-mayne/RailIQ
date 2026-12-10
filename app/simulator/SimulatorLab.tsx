"use client";

import Link from "next/link";
import { useState } from "react";
import { apiSend, errorText, newIdempotencyKey } from "../_lib/client-api.ts";
import { fmtMoney, fmtMs, PSP_LABEL, STATUS_TONE } from "../_lib/format.ts";

export interface SimCredential {
  credential_id: string;
  issuer_country: string;
  card_network: string;
  funding_type: string;
  status: string;
  compatible_providers: string[];
}
interface Payment {
  id: string;
  status: string;
  amount_minor: number;
  currency: string;
  processor_id: string | null;
  failure_reason: string | null;
  amount_captured_minor?: number;
}
interface Trace {
  payment: { status: string; amount_captured_minor: number };
  attempts: Array<{
    attempt_id: string;
    attempt_index: number;
    attempt_context: string;
    processor_id: string;
    status: string;
    normalized_reason: string | null;
    latency_ms: number | null;
    t_ms: number;
  }>;
  routing_decisions: Array<{
    decision_id: string;
    attempt_context: string;
    strategy: string;
    selected_processor: string | null;
    excluded: Array<{ processor_id: string; reason: string }>;
    candidates: Array<{ processor_id: string; estimate: { probability: number } }>;
  }>;
  timeline: Array<{
    event_id?: string;
    type: string;
    previous_status: string | null;
    new_status: string;
    source: string;
    t_ms: number;
  }>;
  recovered_by_retry: boolean;
  pending_next_action: string | null;
}

const SCENARIO_HELP: Record<string, string> = {
  normal: "No injection: the synthetic world decides (most payments approve).",
  provider_outage: "The first processor is unavailable for this payment → one failover.",
  technical_failure: "The first processor fails before reaching the issuer → one failover.",
  insufficient_funds: "Issuer declines for insufficient funds → no retry (would not help).",
  suspected_fraud: "Issuer declines as suspected fraud → no retry.",
  authentication_required: "Issuer requires customer authentication → requires_action.",
  timeout_after_approval:
    "The processor approves but the response is lost → unknown, verified, never rerouted.",
  request_lost: "The request never reaches the processor → unknown, verified, never rerouted.",
  duplicate_submission:
    "Sends the same request twice with one Idempotency-Key → second response is a replay.",
  unsupported_route: "Presentment currency JPY: no processor account supports it → no route.",
};

export function SimulatorLab({
  credentials,
  scenarios,
  canSimulate,
}: {
  credentials: SimCredential[];
  scenarios: string[];
  canSimulate: boolean;
}) {
  const [credential, setCredential] = useState(credentials[0]?.credential_id ?? "");
  const [amount, setAmount] = useState("49.99");
  const [currency, setCurrency] = useState("USD");
  const [scenario, setScenario] = useState("normal");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [payment, setPayment] = useState<Payment | null>(null);
  const [trace, setTrace] = useState<Trace | null>(null);

  const all = ["normal", ...scenarios, "duplicate_submission", "unsupported_route"];
  const minor = Math.round(Number(amount) * 100);

  async function loadTrace(id: string) {
    const t = await apiSend<Trace>("GET", `/payments/${id}/trace`);
    if (t.ok) setTrace(t.body);
  }

  async function submit() {
    setBusy(true);
    setError(null);
    setLog([]);
    setTrace(null);
    setPayment(null);
    const key = newIdempotencyKey("sim");
    const body = {
      order_id: `order_${key}`,
      amount_minor: minor,
      currency: scenario === "unsupported_route" ? "JPY" : currency,
      credential_id: credential,
      ...(scenarios.includes(scenario) ? { metadata: { simulation_scenario: scenario } } : {}),
    };
    const lines: string[] = [];
    const r = await apiSend<Payment>("POST", "/payments", body, { "idempotency-key": key });
    lines.push(
      `POST /payments → ${r.status}${r.ok ? ` ${r.body.status}` : ` ${r.body.error?.code}`}`,
    );
    if (scenario === "duplicate_submission" && r.ok) {
      const again = await apiSend<Payment>("POST", "/payments", body, { "idempotency-key": key });
      lines.push(
        `POST /payments (same key, same body) → ${again.status} ${again.body.id === r.body.id ? "same payment returned: replay, no second authorization" : "DIFFERENT payment (unexpected)"}`,
      );
    }
    setLog(lines);
    const id = r.body.id ?? (r.body as { error?: { payment_id?: string } }).error?.payment_id;
    if (r.ok) setPayment(r.body);
    else setError(errorText(r));
    if (id) await loadTrace(id);
    setBusy(false);
  }

  async function follow(path: string, body: unknown, label: string) {
    if (!payment) return;
    setBusy(true);
    setError(null);
    const r = await apiSend<Payment>("POST", `/payments/${payment.id}/${path}`, body, {
      "idempotency-key": newIdempotencyKey(path.slice(0, 4)),
    });
    setLog((l) => [
      ...l,
      `${label} → ${r.status}${r.ok ? ` ${r.body.status}` : ` ${r.body.error?.code}`}`,
    ]);
    if (r.ok) setPayment(r.body);
    else setError(errorText(r));
    await loadTrace(payment.id);
    setBusy(false);
  }

  const status = trace?.payment.status ?? payment?.status;
  return (
    <section aria-labelledby="sim-h" className="card">
      <h3 id="sim-h">Submit a synthetic payment</h3>
      <p className="muted small">
        Uses the real <code>POST /api/v1/payments</code> with your session: same idempotency,
        eligibility, routing, retry and recovery as any integration. Scenarios are bound to this one
        payment and recorded on its trace. Synthetic credentials only. There is no card number
        anywhere in RailIQ.
      </p>
      {!canSimulate ? (
        <p className="state" role="note">
          Your role (viewer) can read results but cannot submit payments. The server refuses it.
        </p>
      ) : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        aria-label="Simulated payment"
      >
        <div className="form-grid">
          <label>
            Synthetic credential
            <select value={credential} onChange={(e) => setCredential(e.target.value)}>
              {credentials.map((c) => (
                <option key={c.credential_id} value={c.credential_id}>
                  {c.credential_id} · {c.card_network} {c.funding_type} · {c.issuer_country}
                  {c.status !== "active" ? ` · ${c.status}` : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            Amount
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              pattern="\d+(\.\d{1,2})?"
              required
            />
          </label>
          <label>
            Currency
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              disabled={scenario === "unsupported_route"}
            >
              {["USD", "GBP", "EUR", "BRL", "INR"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Scenario
            <select value={scenario} onChange={(e) => setScenario(e.target.value)}>
              {all.map((s) => (
                <option key={s} value={s}>
                  {s.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small">{SCENARIO_HELP[scenario]}</p>
        <div className="actions">
          <button className="btn" type="submit" disabled={!canSimulate || busy || !(minor > 0)}>
            {busy ? "Working…" : "Submit payment"}
          </button>
        </div>
      </form>

      {log.length ? (
        <pre className="json" aria-label="API calls">
          {log.join("\n")}
        </pre>
      ) : null}
      {error ? (
        <p className="state err" role="alert">
          {error}
        </p>
      ) : null}

      {payment || trace ? (
        <div aria-live="polite">
          <h4 style={{ marginTop: 16 }}>
            Result{" "}
            {status ? <span className={`badge ${STATUS_TONE[status] ?? ""}`}>{status}</span> : null}
            {trace?.recovered_by_retry ? (
              <span className="badge ok">recovered by retry</span>
            ) : null}
          </h4>
          {payment ? (
            <p>
              <Link href={`/transactions/${payment.id}`} className="mono">
                {payment.id}
              </Link>{" "}
              · {fmtMoney(payment.amount_minor, payment.currency)}
              {payment.failure_reason ? ` · ${payment.failure_reason.replaceAll("_", " ")}` : ""}
              {trace?.pending_next_action ? ` · next: ${trace.pending_next_action}` : ""}
            </p>
          ) : null}
          <div className="actions">
            {status === "authorized" ? (
              <>
                <button
                  className="btn"
                  type="button"
                  disabled={!canSimulate || busy}
                  onClick={() => void follow("capture", {}, "Capture")}
                >
                  Capture
                </button>
                <button
                  className="btn secondary"
                  type="button"
                  disabled={!canSimulate || busy}
                  onClick={() => void follow("cancel", {}, "Cancel")}
                >
                  Cancel (void)
                </button>
              </>
            ) : null}
            {status === "requires_action" ? (
              <>
                <button
                  className="btn"
                  type="button"
                  disabled={!canSimulate || busy}
                  onClick={() =>
                    void follow(
                      "authentication",
                      { simulated_result: "succeeded" },
                      "Customer authenticates",
                    )
                  }
                >
                  Customer completes authentication
                </button>
                <button
                  className="btn secondary"
                  type="button"
                  disabled={!canSimulate || busy}
                  onClick={() =>
                    void follow(
                      "authentication",
                      { simulated_result: "failed" },
                      "Customer fails authentication",
                    )
                  }
                >
                  Customer fails authentication
                </button>
              </>
            ) : null}
          </div>
          {trace ? <TraceSummary t={trace} /> : null}
        </div>
      ) : null}
    </section>
  );
}

function TraceSummary({ t }: { t: Trace }) {
  return (
    <div className="grid cols-2" style={{ marginTop: 12 }}>
      <div>
        <h5>Routing decisions</h5>
        {t.routing_decisions.length ? (
          <ol>
            {t.routing_decisions.map((d) => (
              <li key={d.decision_id}>
                {d.attempt_context.replace("_", " ")}:{" "}
                <strong>
                  {d.selected_processor ? PSP_LABEL[d.selected_processor] : "no route"}
                </strong>{" "}
                <span className="muted small">({d.strategy})</span>
                {d.excluded.length ? (
                  <div className="small muted">
                    excluded:{" "}
                    {d.excluded
                      .map((x) => `${PSP_LABEL[x.processor_id]} (${x.reason.replaceAll("_", " ")})`)
                      .join(", ")}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted small">No routing decision (failed before routing).</p>
        )}
        <h5>Attempts</h5>
        {t.attempts.length ? (
          <ol>
            {t.attempts.map((a) => (
              <li key={a.attempt_id}>
                {PSP_LABEL[a.processor_id]}:{" "}
                <span className={`badge ${STATUS_TONE[a.status] ?? ""}`}>{a.status}</span>
                {a.normalized_reason && a.normalized_reason !== "approved"
                  ? ` ${a.normalized_reason.replaceAll("_", " ")}`
                  : ""}
                <span className="muted small">
                  {" "}
                  · {a.latency_ms === null ? "no response" : fmtMs(a.latency_ms)}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted small">No attempt was made.</p>
        )}
      </div>
      <div>
        <h5>Timeline (recorded)</h5>
        <ol className="timeline">
          {t.timeline.map((e, i) => (
            <li key={e.event_id ?? i}>
              <span className="t mono">+{e.t_ms} ms</span>
              <span className="rail" aria-hidden="true" />
              <span>
                {e.previous_status ?? "—"} → <strong>{e.new_status}</strong>{" "}
                <span className="muted small">
                  {e.type.replaceAll("_", " ")} · {e.source}
                </span>
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
