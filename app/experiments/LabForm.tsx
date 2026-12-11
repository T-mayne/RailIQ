"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiSend, errorText } from "../_lib/client-api.ts";

export interface LabOptions {
  limits: {
    min_size: number;
    max_size: number;
    max_seeds: number;
    min_arms: number;
    max_arms: number;
    max_starts_per_hour: number;
  };
  scenarios: Array<{ scenario_id: string; label: string; start: string; days: number }>;
  strategies: string[];
  estimators: string[];
  pricing_books: Array<{ id: string; label: string }>;
}

interface Arm {
  strategy: string;
  retry_budget: 0 | 1;
  breaker: boolean;
  estimator: string;
  pricing_book: string;
}

const DEFAULT_ARMS: Arm[] = [
  {
    strategy: "static_failover",
    retry_budget: 1,
    breaker: true,
    estimator: "smoothed",
    pricing_book: "v1",
  },
  {
    strategy: "expected_contribution",
    retry_budget: 1,
    breaker: true,
    estimator: "smoothed",
    pricing_book: "v1",
  },
];

/**
 * Lab run form. The server validates everything again (bounds, roles, one job per workspace,
 * rate limit) and is the only authority; this form just mirrors the published limits.
 */
export function LabForm({ options, running }: { options: LabOptions; running: string | null }) {
  const router = useRouter();
  const [scenario, setScenario] = useState(options.scenarios[0]?.scenario_id ?? "normal");
  const [size, setSize] = useState(2_000);
  const [seeds, setSeeds] = useState("1, 2, 3");
  const [arms, setArms] = useState<Arm[]>(DEFAULT_ARMS);
  const [baseline, setBaseline] = useState(0);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setArm = (i: number, patch: Partial<Arm>) =>
    setArms((a) => a.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const sc = options.scenarios.find((s) => s.scenario_id === scenario);
  const seedList = seeds
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  const runs = arms.length * seedList.length;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await apiSend<{ experiment_id: string }>("POST", "/experiments", {
      scenario_id: scenario,
      size,
      seeds: seedList,
      arms,
      baseline,
      ...(title.trim() ? { title: title.trim() } : {}),
    });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    router.push(`/experiments/${r.body.experiment_id}`);
  }

  return (
    <form className="card stack" onSubmit={submit} aria-labelledby="lab-h">
      <h3 id="lab-h">Run a lab experiment</h3>
      <p className="muted small">
        Every arm replays the same synthetic requests with the same hidden outcomes, so differences
        come from routing. Bounded to {options.limits.max_size.toLocaleString("en-US")} requests,{" "}
        {options.limits.max_seeds} seeds and {options.limits.max_arms} arms; one run per workspace
        at a time.
      </p>
      {running ? (
        <p className="state" role="status">
          A run is in progress (<a href={`/experiments/${running}`}>{running}</a>); a new one can
          start when it ends.
        </p>
      ) : null}
      <div className="form-grid">
        <label>
          Scenario
          <select value={scenario} onChange={(e) => setScenario(e.target.value)}>
            {options.scenarios.map((s) => (
              <option key={s.scenario_id} value={s.scenario_id}>
                {s.label}
              </option>
            ))}
          </select>
          {sc ? (
            <span className="muted small">
              Simulated window: {sc.start.slice(0, 10)}, {sc.days} day{sc.days > 1 ? "s" : ""}
            </span>
          ) : null}
        </label>
        <label>
          Requests per seed
          <input
            type="number"
            min={options.limits.min_size}
            max={options.limits.max_size}
            step={100}
            value={size}
            onChange={(e) => setSize(Number(e.target.value))}
          />
        </label>
        <label>
          Seeds (comma separated)
          <input value={seeds} onChange={(e) => setSeeds(e.target.value)} />
          <span className="muted small">With one seed no interval is shown.</span>
        </label>
        <label>
          Title (optional)
          <input maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
      </div>

      <fieldset>
        <legend>Arms</legend>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Baseline</th>
                <th scope="col">Strategy</th>
                <th scope="col">Retry</th>
                <th scope="col">Breaker</th>
                <th scope="col">Estimator</th>
                <th scope="col">Pricing</th>
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {arms.map((a, i) => (
                <tr key={i}>
                  <td>
                    <input
                      type="radio"
                      name="baseline"
                      aria-label={`Arm ${i + 1} is the baseline`}
                      checked={baseline === i}
                      onChange={() => setBaseline(i)}
                    />
                  </td>
                  <td>
                    <select
                      aria-label={`Arm ${i + 1} strategy`}
                      value={a.strategy}
                      onChange={(e) => setArm(i, { strategy: e.target.value })}
                    >
                      {options.strategies.map((s) => (
                        <option key={s} value={s}>
                          {s.replaceAll("_", " ")}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select
                      aria-label={`Arm ${i + 1} retry`}
                      value={a.retry_budget}
                      onChange={(e) => setArm(i, { retry_budget: Number(e.target.value) as 0 | 1 })}
                    >
                      <option value={1}>one safe retry</option>
                      <option value={0}>none</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Arm ${i + 1} circuit breaker`}
                      checked={a.breaker}
                      onChange={(e) => setArm(i, { breaker: e.target.checked })}
                    />
                  </td>
                  <td>
                    <select
                      aria-label={`Arm ${i + 1} estimator`}
                      value={a.estimator}
                      onChange={(e) => setArm(i, { estimator: e.target.value })}
                    >
                      {options.estimators.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select
                      aria-label={`Arm ${i + 1} pricing`}
                      value={a.pricing_book}
                      onChange={(e) => setArm(i, { pricing_book: e.target.value })}
                    >
                      {options.pricing_books.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn ghost"
                      disabled={arms.length <= options.limits.min_arms}
                      onClick={() => {
                        setArms((x) => x.filter((_, j) => j !== i));
                        setBaseline((b) => (b === i ? 0 : b > i ? b - 1 : b));
                      }}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          type="button"
          className="btn secondary"
          disabled={arms.length >= options.limits.max_arms}
          onClick={() => setArms((x) => [...x, { ...DEFAULT_ARMS[0]!, strategy: "least_cost" }])}
        >
          Add arm
        </button>
      </fieldset>

      <p className="muted small">
        {runs} arm × seed run{runs === 1 ? "" : "s"} of {size.toLocaleString("en-US")} requests.
        Drift is a scenario and the PSP B fee change is a pricing option: both exist only inside
        experiments.
      </p>
      {error ? (
        <p className="state err" role="alert">
          {error}
        </p>
      ) : null}
      <div>
        <button className="btn" type="submit" disabled={busy || Boolean(running)}>
          {busy ? "Starting…" : "Run experiment"}
        </button>
      </div>
    </form>
  );
}
