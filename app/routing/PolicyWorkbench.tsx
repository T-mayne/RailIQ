"use client";

import { useRouter } from "next/navigation.js";
import { useState } from "react";
import { apiSend, errorText } from "../_lib/client-api.ts";
import { fmtMoney, fmtPct, fmtTime, PSP_LABEL } from "../_lib/format.ts";

export interface PolicyRow {
  policy_id: string;
  version: number;
  status: "draft" | "active" | "archived";
  strategy: string;
  margin_bps: number;
  allowed_processors: string[];
  processor_rules: unknown[];
  retry_budget: 0 | 1;
  notes: string | null;
  based_on: string | null;
  created_by: string;
  created_at: string;
  activated_by: string | null;
  activated_at: string | null;
}
interface Credential {
  credential_id: string;
  issuer_country: string;
  card_network: string;
  funding_type: string;
  compatible_providers: string[];
}
interface Preview {
  policy_id: string;
  strategy: string;
  selection: { selected: string | null; ranking: string[]; tie_break_rule: string };
  evaluation: {
    candidates: Array<{
      processor_id: string;
      estimate: { probability: number; trials: number; fallback_level: string };
      fee: {
        currency: string;
        success_fee_minor: number;
        failed_fee_minor: number;
        cross_border: boolean;
      };
      expected_contribution_minor: number;
    }>;
    excluded: Array<{ processor_id: string; reason: string }>;
    versions: Record<string, string>;
  };
}

const STRATEGY_HELP: Record<string, string> = {
  static_primary: "Merchant preference order, no failover (benchmark). Retry budget must be 0.",
  static_failover: "Merchant preference order with one failover. Retry budget must be 1.",
  round_robin: "Spread traffic evenly (deterministic hash).",
  least_cost: "Lowest estimated fee among eligible routes.",
  highest_approval: "Highest estimated approval probability.",
  lowest_latency: "Lowest estimated processor latency.",
  expected_contribution: "Maximise p·(amount·margin − fee) − (1−p)·failed fee.",
};
const TONE: Record<string, string> = { active: "ok", draft: "info", archived: "" };

export function PolicyWorkbench({
  policies,
  effective,
  strategies,
  credentials,
  permissions,
  publicDemo = false,
}: {
  policies: PolicyRow[];
  effective: PolicyRow;
  strategies: string[];
  credentials: Credential[];
  permissions: string[];
  publicDemo?: boolean;
}) {
  const router = useRouter();
  const canDraft = permissions.includes("draft_policy");
  const canActivate = permissions.includes("activate_policy");
  const [strategy, setStrategy] = useState(effective.strategy);
  const [retry, setRetry] = useState<0 | 1>(effective.retry_budget);
  const [margin, setMargin] = useState(effective.margin_bps);
  const [allowed, setAllowed] = useState<string[]>(effective.allowed_processors);
  const [rules, setRules] = useState(JSON.stringify(effective.processor_rules ?? [], null, 0));
  const [notes, setNotes] = useState("");
  const [credential, setCredential] = useState(credentials[0]?.credential_id ?? "");
  const [amount, setAmount] = useState("100.00");
  const [currency, setCurrency] = useState("USD");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  function draft(): unknown {
    let processor_rules: unknown;
    try {
      processor_rules = rules.trim() ? JSON.parse(rules) : [];
    } catch {
      throw new Error("Processor rules must be valid JSON (an array).");
    }
    return {
      strategy,
      retry_budget: retry,
      margin_bps: margin,
      allowed_processors: allowed,
      processor_rules,
      notes: notes.trim() || null,
    };
  }
  const minor = () => Math.round(Number(amount) * 100);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ tone: "err", text: e instanceof Error ? e.message : "Failed" });
    } finally {
      setBusy(false);
    }
  }

  const runPreview = () =>
    act(async () => {
      const r = await apiSend<Preview>("POST", "/routing/preview", {
        draft: draft(),
        credential_id: credential,
        amount_minor: minor(),
        currency,
      });
      if (!r.ok) throw new Error(errorText(r));
      setPreview(r.body);
    });
  const saveDraft = () =>
    act(async () => {
      const r = await apiSend<PolicyRow>("POST", "/routing/policies", draft());
      if (!r.ok) throw new Error(errorText(r));
      setMessage({
        tone: "ok",
        text: `Saved draft ${r.body.policy_id} (v${r.body.version}). Audited.`,
      });
      router.refresh();
    });
  const lifecycle = (id: string, action: "activate" | "rollback") =>
    act(async () => {
      const r = await apiSend<{ activated: string; archived: string | null }>(
        "POST",
        `/routing/policies/${id}/${action}`,
      );
      if (!r.ok) throw new Error(errorText(r));
      setMessage({
        tone: "ok",
        text: `${action === "activate" ? "Activated" : "Rolled back: activated"} ${r.body.activated}${r.body.archived ? `, archived ${r.body.archived}` : ""}. New payments use it; existing payments keep their pinned version.`,
      });
      router.refresh();
    });

  return (
    <>
      <section aria-labelledby="versions-h" className="card">
        <h3 id="versions-h">Versions</h3>
        {!canActivate ? (
          <p className="muted small">
            {publicDemo
              ? "Disabled in the public demo so visitors cannot change what others see. Run RailIQ locally to try it."
              : "Activation and rollback are admin-only (enforced by the server)."}
          </p>
        ) : null}
        {policies.length === 0 ? (
          <p className="muted">
            No stored policies: the built-in default ({effective.strategy}) applies.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Version</th>
                  <th scope="col">Status</th>
                  <th scope="col">Strategy</th>
                  <th scope="col">Retry</th>
                  <th scope="col">Allowed</th>
                  <th scope="col">Created</th>
                  <th scope="col">Activated</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {policies.map((p) => (
                  <tr key={p.policy_id}>
                    <td className="mono">
                      v{p.version}
                      {p.based_on ? (
                        <span className="muted small">
                          {" "}
                          (copy of {p.based_on.split("_").at(-1)})
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <span className={`badge ${TONE[p.status]}`}>{p.status}</span>
                    </td>
                    <td>{p.strategy}</td>
                    <td>{p.retry_budget}</td>
                    <td>
                      {p.allowed_processors
                        .map((a) => PSP_LABEL[a]?.replace(" (sim)", ""))
                        .join(", ")}
                    </td>
                    <td className="small">
                      {fmtTime(p.created_at)}
                      <br />
                      <span className="mono muted">{p.created_by}</span>
                    </td>
                    <td className="small">
                      {p.activated_at ? (
                        <>
                          {fmtTime(p.activated_at)}
                          <br />
                          <span className="mono muted">{p.activated_by}</span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {p.status === "draft" ? (
                        <button
                          className="btn"
                          type="button"
                          disabled={!canActivate || busy}
                          onClick={() => void lifecycle(p.policy_id, "activate")}
                        >
                          Activate v{p.version}
                        </button>
                      ) : p.status === "archived" ? (
                        <button
                          className="btn secondary"
                          type="button"
                          disabled={!canActivate || busy}
                          onClick={() => void lifecycle(p.policy_id, "rollback")}
                        >
                          Roll back to v{p.version}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="builder-h" className="card">
        <h3 id="builder-h">Draft a policy</h3>
        <p className="muted small">
          Starts from the effective policy. Preview scores a hypothetical payment with the real
          routing engine and stores nothing; saving creates a new immutable draft version.
          {!canDraft
            ? publicDemo
              ? " Saving drafts is disabled in the public demo; previews still work."
              : " Your role can preview but not save drafts."
            : ""}
        </p>
        <div className="form-grid">
          <label>
            Strategy
            <select value={strategy} onChange={(e) => setStrategy(e.target.value)}>
              {strategies.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label>
            Retry budget
            <select value={retry} onChange={(e) => setRetry(Number(e.target.value) as 0 | 1)}>
              <option value={0}>0 (no failover)</option>
              <option value={1}>1 (one failover after a confirmed failure)</option>
            </select>
          </label>
          <label>
            Contribution margin (bps)
            <input
              type="number"
              min={0}
              max={10000}
              value={margin}
              onChange={(e) => setMargin(Number(e.target.value))}
            />
          </label>
          <fieldset className="inline">
            <legend className="small">Allowed processors</legend>
            {["psp_a", "psp_b", "psp_c"].map((p) => (
              <label key={p}>
                <input
                  type="checkbox"
                  checked={allowed.includes(p)}
                  onChange={(e) =>
                    setAllowed((xs) =>
                      e.target.checked ? [...xs, p].sort() : xs.filter((x) => x !== p),
                    )
                  }
                />
                {PSP_LABEL[p]}
              </label>
            ))}
          </fieldset>
        </div>
        <p className="muted small">{STRATEGY_HELP[strategy]}</p>
        <div className="form-grid">
          <label style={{ gridColumn: "span 2" }}>
            Processor rules (JSON array, optional)
            <input
              className="mono"
              value={rules}
              onChange={(e) => setRules(e.target.value)}
              placeholder='[{"processor_id":"psp_a","deny_issuer_countries":["BR"]}]'
            />
          </label>
          <label style={{ gridColumn: "span 2" }}>
            Notes
            <input value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>

        <h4 style={{ marginTop: 16 }}>Preview on a sample payment</h4>
        <div className="form-grid">
          <label>
            Synthetic credential
            <select value={credential} onChange={(e) => setCredential(e.target.value)}>
              {credentials.map((c) => (
                <option key={c.credential_id} value={c.credential_id}>
                  {c.credential_id} · {c.card_network} {c.funding_type} · {c.issuer_country}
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
            />
          </label>
          <label>
            Currency
            <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {["USD", "GBP", "EUR", "BRL", "INR"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="actions">
          <button
            className="btn secondary"
            type="button"
            disabled={busy}
            onClick={() => void runPreview()}
          >
            Preview routing
          </button>
          <button
            className="btn"
            type="button"
            disabled={!canDraft || busy}
            onClick={() => void saveDraft()}
          >
            Save as draft
          </button>
        </div>
        {message ? (
          <p className={`state ${message.tone === "err" ? "err" : ""}`} role="status">
            {message.text}
          </p>
        ) : null}
        {preview ? <PreviewResult p={preview} currency={currency} /> : null}
      </section>
    </>
  );
}

function PreviewResult({ p, currency }: { p: Preview; currency: string }) {
  return (
    <div aria-live="polite" style={{ marginTop: 12 }}>
      <p>
        Selected:{" "}
        <strong>{p.selection.selected ? PSP_LABEL[p.selection.selected] : "no route"}</strong>{" "}
        <span className="muted small">
          ({p.strategy}; ranking {p.selection.ranking.join(" → ") || "—"};{" "}
          {p.selection.tie_break_rule})
        </span>
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Processor</th>
              <th scope="col" className="num">
                Est. approval
              </th>
              <th scope="col" className="num">
                Fee if approved / declined
              </th>
              <th scope="col" className="num">
                Expected contribution
              </th>
            </tr>
          </thead>
          <tbody>
            {p.evaluation.candidates.map((c) => (
              <tr key={c.processor_id}>
                <td>{PSP_LABEL[c.processor_id]}</td>
                <td className="num">
                  {fmtPct(c.estimate.probability)}{" "}
                  <span className="muted small">
                    ({c.estimate.fallback_level}, n={c.estimate.trials})
                  </span>
                </td>
                <td className="num">
                  {fmtMoney(c.fee.success_fee_minor, c.fee.currency)} /{" "}
                  {fmtMoney(c.fee.failed_fee_minor, c.fee.currency)}
                  {c.fee.cross_border ? <span className="badge">cross-border</span> : null}
                </td>
                <td className="num">{fmtMoney(c.expected_contribution_minor, currency)}</td>
              </tr>
            ))}
            {p.evaluation.excluded.map((x) => (
              <tr key={`x-${x.processor_id}`} className="muted">
                <td>{PSP_LABEL[x.processor_id]}</td>
                <td colSpan={3}>
                  excluded: <span className="badge warn">{x.reason.replaceAll("_", " ")}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Estimates are model outputs ({Object.values(p.evaluation.versions).join(" · ")}), not
        observations. Nothing was stored.
      </p>
    </div>
  );
}
