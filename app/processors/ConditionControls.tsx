"use client";

import { useRouter } from "next/navigation.js";
import { useState } from "react";
import { apiSend, errorText } from "../_lib/client-api.ts";
import { PSP_LABEL } from "../_lib/format.ts";

interface Window {
  name: string;
  provider: string;
  start: string;
  end: string;
}

const PRESET_HELP: Record<string, string> = {
  outage: "Processor unavailable: every request fails technically.",
  degraded: "Elevated technical errors and slower responses.",
  slow: "Much slower responses; some exceed the 8 s timeout and become unknown.",
};

/**
 * Admin-only simulation controls. They start a real condition window in the simulated
 * providers; routing then reacts through the ordinary breaker path (visible in decisions).
 * The server enforces the role; non-admins see the controls disabled with the reason.
 */
export function ConditionControls({
  canControl,
  publicDemo = false,
  presets,
  active,
  unavailable,
}: {
  canControl: boolean;
  publicDemo?: boolean;
  presets: string[];
  active: Window[];
  unavailable: Record<string, string>;
}) {
  const router = useRouter();
  const [provider, setProvider] = useState("psp_a");
  const [preset, setPreset] = useState(presets[0] ?? "outage");
  const [minutes, setMinutes] = useState(10);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  async function run(method: "POST" | "DELETE", body?: unknown) {
    setBusy(true);
    setMessage(null);
    const r = await apiSend<{ started?: Window; cleared?: number }>(
      method,
      "/simulation/conditions",
      body,
    );
    setBusy(false);
    if (!r.ok) return setMessage({ tone: "err", text: errorText(r) });
    setMessage({
      tone: "ok",
      text:
        method === "POST"
          ? `Started ${preset} on ${PSP_LABEL[provider] ?? "all processors"} until ${r.body.started?.end.slice(11, 19)}Z. Audited.`
          : `Cleared ${r.body.cleared ?? 0} condition(s). Audited.`,
    });
    router.refresh();
  }

  return (
    <div>
      {!canControl ? (
        <p className="muted small">
          {publicDemo
            ? "Disabled in the public demo so visitors cannot change what others see. Run RailIQ locally to try it."
            : "Your role can view conditions but not change them (admin only, enforced by the server)."}
        </p>
      ) : null}
      <form
        className="filters"
        aria-label="Start a simulated condition"
        onSubmit={(e) => {
          e.preventDefault();
          void run("POST", { provider, preset, duration_s: minutes * 60 });
        }}
      >
        <label>
          Processor
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            disabled={!canControl}
          >
            {["psp_a", "psp_b", "psp_c"].map((p) => (
              <option key={p} value={p}>
                {PSP_LABEL[p]}
              </option>
            ))}
            <option value="*">All processors</option>
          </select>
        </label>
        <label>
          Condition
          <select value={preset} onChange={(e) => setPreset(e.target.value)} disabled={!canControl}>
            {presets.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label>
          Minutes
          <input
            type="number"
            min={1}
            max={1440}
            value={minutes}
            onChange={(e) => setMinutes(Math.max(1, Math.min(1440, Number(e.target.value) || 1)))}
            disabled={!canControl}
            style={{ width: 80 }}
          />
        </label>
        <button className="btn" type="submit" disabled={!canControl || busy}>
          Start condition
        </button>
        <button
          className="btn secondary"
          type="button"
          disabled={!canControl || busy || active.length === 0}
          onClick={() => void run("DELETE")}
        >
          Clear all
        </button>
      </form>
      <p className="muted small">{PRESET_HELP[preset]}</p>
      {message ? (
        <p className={`state ${message.tone === "err" ? "err" : ""}`} role="status">
          {message.text}
        </p>
      ) : null}
      <h4>Active conditions</h4>
      {active.length ? (
        <ul>
          {active.map((w, i) => (
            <li key={`${w.name}-${i}`}>
              <span className="badge err">{w.name.replace("manual_", "")}</span>{" "}
              {PSP_LABEL[w.provider] ?? "All processors"} until{" "}
              <span className="mono">{w.end.slice(11, 19)}Z</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">None. Processors behave normally.</p>
      )}
      <p className="muted small">
        Not available yet:{" "}
        {Object.entries(unavailable)
          .map(([k, v]) => `${k.replace("_", " ")} (${v})`)
          .join("; ")}
        .
      </p>
    </div>
  );
}
