"use client";

import { useState } from "react";
import { computeRoi, SPEC_ROI_EXAMPLE, type RoiInputs } from "../../lib/analytics/roi.ts";

const usd = (minor: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(minor / 100);

const FIELDS: Array<{ key: keyof RoiInputs; label: string; unit: "usd" | "pct" | "bps" }> = [
  { key: "monthly_attempted_minor", label: "Monthly attempted volume", unit: "usd" },
  { key: "baseline_auth_bps", label: "Baseline authorization", unit: "pct" },
  { key: "uplift_bps", label: "Hypothetical uplift (pp)", unit: "pct" },
  { key: "incremental_margin_bps", label: "Incremental margin, net of fees", unit: "pct" },
  { key: "fee_reduction_bps", label: "Fee reduction (bps)", unit: "bps" },
];

const toInput = (v: number, unit: string) =>
  unit === "usd" ? v / 100 : unit === "pct" ? v / 100 : v;
const fromInput = (v: number, unit: string) =>
  Math.round(unit === "usd" ? v * 100 : unit === "pct" ? v * 100 : v);

/** Spec §17 ROI model. MODELED from editable assumptions; never a measured result. */
export function RoiCalculator() {
  const [inputs, setInputs] = useState<RoiInputs>(SPEC_ROI_EXAMPLE);
  let result: ReturnType<typeof computeRoi> | null = null;
  let error: string | null = null;
  try {
    result = computeRoi(inputs);
  } catch (e) {
    error = e instanceof Error ? e.message : "invalid inputs";
  }
  return (
    <section className="card grid" aria-labelledby="roi-h">
      <h2 id="roi-h">
        ROI calculator <span className="badge modeled">modeled</span>
      </h2>
      <p className="muted small" style={{ margin: 0 }}>
        Assumptions, not observations. Defaults reproduce the spec example. Measured, simulated
        comparisons are in <a href="/experiments">Experiments</a>.
      </p>
      <div className="filters">
        {FIELDS.map((f) => (
          <label key={f.key}>
            {f.label} {f.unit === "usd" ? "($)" : f.unit === "pct" ? "(%)" : "(bps)"}
            <input
              type="number"
              min={0}
              step={f.unit === "usd" ? 1000 : f.unit === "pct" ? 0.1 : 1}
              value={toInput(inputs[f.key], f.unit)}
              onChange={(e) =>
                setInputs({ ...inputs, [f.key]: fromInput(Number(e.target.value || 0), f.unit) })
              }
            />
          </label>
        ))}
        <button className="btn ghost" type="button" onClick={() => setInputs(SPEC_ROI_EXAMPLE)}>
          Spec defaults
        </button>
      </div>
      {error ? (
        <div className="state err" role="alert">
          {error}
        </div>
      ) : result ? (
        <div aria-live="polite">
          <dl className="kv">
            <dt>Recovered volume / month</dt>
            <dd>{usd(result.recovered_minor)}</dd>
            <dt>Margin on recovered volume</dt>
            <dd>{usd(result.margin_on_recovered_minor)}</dd>
            <dt>Fee savings on baseline approved volume</dt>
            <dd>{usd(result.fee_savings_minor)}</dd>
            <dt>
              <strong>Incremental contribution / month</strong>
            </dt>
            <dd>
              <strong>{usd(result.monthly_contribution_minor)}</strong> (
              {usd(result.annual_contribution_minor)} / year)
            </dd>
          </dl>
          <ul className="muted small">
            {result.caveats.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
