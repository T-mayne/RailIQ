"use client";

import { useState } from "react";
import { expectedContribution } from "../../lib/pricing/fees.ts";
import { fmtMoney, PSP_LABEL } from "../_lib/format.ts";

interface Route {
  id: string;
  p: number; // approval probability, %
  fee: number; // success fee, USD
  failedFee: number; // failed-attempt fee, USD
  latency: number; // ms
}

const START: Route[] = [
  { id: "psp_a", p: 91, fee: 3.2, failedFee: 0, latency: 240 },
  { id: "psp_b", p: 92, fee: 2.8, failedFee: 0, latency: 310 },
  { id: "psp_c", p: 90, fee: 2.5, failedFee: 0.05, latency: 190 },
];
const cents = (usd: number) => Math.round(usd * 100);

/**
 * Decision-model playground. Every number here is an ASSUMPTION typed by the user, scored with
 * the same `expectedContribution` function the router uses (integer minor units, HALF_UP).
 * It shows how each strategy's objective picks a route; it does not predict real outcomes.
 */
export function DecisionPlayground() {
  const [amount, setAmount] = useState(100);
  const [margin, setMargin] = useState(30);
  const [routes, setRoutes] = useState(START);
  const set = (i: number, k: keyof Route, v: number) =>
    setRoutes((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  const scored = routes.map((r) => ({
    ...r,
    e: expectedContribution({
      amount_minor: cents(amount),
      margin_bps: Math.round(margin * 100),
      probability: Math.min(1, Math.max(0, r.p / 100)),
      success_fee_minor: cents(r.fee),
      failed_fee_minor: cents(r.failedFee),
    }).expected_contribution_minor,
  }));
  const best = (key: (r: (typeof scored)[number]) => number) =>
    scored.reduce((a, b) => (key(b) > key(a) ? b : a)).id;
  const winners: Array<[string, string]> = [
    ["expected_contribution", best((r) => r.e)],
    ["highest_approval", best((r) => r.p)],
    ["least_cost", best((r) => -r.fee)],
    ["lowest_latency", best((r) => -r.latency)],
  ];

  return (
    <section aria-labelledby="play-h" className="card">
      <h3 id="play-h">
        Decision lab <span className="badge modeled">assumptions</span>
      </h3>
      <p className="muted small">
        Type your own assumptions. Each route is scored with the router&apos;s formula{" "}
        <code>E = p·(V·m − F) − (1 − p)·D</code> (integer cents, half-up). Latency does not enter E;
        it only matters to the lowest-latency strategy. This explains the objectives. It is not a
        forecast.
      </p>
      <div className="form-grid">
        <label>
          Payment amount (USD)
          <input
            type="number"
            min={0.5}
            step={0.01}
            value={amount}
            onChange={(e) => setAmount(Number(e.target.value) || 0)}
          />
        </label>
        <label>
          Contribution margin (%)
          <input
            type="number"
            min={0}
            max={100}
            step={0.5}
            value={margin}
            onChange={(e) => setMargin(Number(e.target.value) || 0)}
          />
        </label>
      </div>
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table>
          <thead>
            <tr>
              <th scope="col">Route</th>
              <th scope="col">Approval p (%)</th>
              <th scope="col">Fee if approved (USD)</th>
              <th scope="col">Fee if declined (USD)</th>
              <th scope="col">Latency (ms)</th>
              <th scope="col" className="num">
                Expected contribution E
              </th>
            </tr>
          </thead>
          <tbody>
            {scored.map((r, i) => (
              <tr key={r.id}>
                <th scope="row">{PSP_LABEL[r.id]}</th>
                {(["p", "fee", "failedFee", "latency"] as const).map((k) => (
                  <td key={k}>
                    <input
                      type="number"
                      aria-label={`${PSP_LABEL[r.id]} ${k}`}
                      step={k === "p" ? 0.1 : k === "latency" ? 10 : 0.01}
                      min={0}
                      max={k === "p" ? 100 : undefined}
                      value={r[k]}
                      onChange={(e) => set(i, k, Number(e.target.value) || 0)}
                      style={{ width: 90 }}
                    />
                  </td>
                ))}
                <td className="num">
                  <strong>{fmtMoney(r.e, "USD")}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h5>Which route each objective picks</h5>
      <ul>
        {winners.map(([s, id]) => (
          <li key={s}>
            <code>{s}</code> → <strong>{PSP_LABEL[id]}</strong>
          </li>
        ))}
      </ul>
      <p className="muted small">
        Ties go to the first route listed here; the real router breaks ties by documented rules and
        merchant preference.
      </p>
    </section>
  );
}
