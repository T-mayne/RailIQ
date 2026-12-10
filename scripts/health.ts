/**
 * Processor health and circuit-breaker state on the running server (M6):
 *   npm run health [-- http://localhost:3000]
 *   npm run health -- --outage psp_a [--seconds 300]   # SIMULATION: start an outage window
 *   npm run health -- --degrade psp_a | --slow psp_a | --clear
 *
 * Breaker state lives in the server process; this calls the admin-only internal endpoints.
 */
import { parseArgs } from "node:util";
import { internalCall } from "./internal-call.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    outage: { type: "string" },
    degrade: { type: "string" },
    slow: { type: "string" },
    clear: { type: "boolean" },
    seconds: { type: "string", default: "300" },
  },
});
const base = positionals[0];
const preset = values.outage
  ? "outage"
  : values.degrade
    ? "degraded"
    : values.slow
      ? "slow"
      : values.clear
        ? "clear"
        : null;
if (preset) {
  const provider = values.outage ?? values.degrade ?? values.slow ?? "*";
  const r = await internalCall(
    "/simulation/scenario",
    { provider, preset, duration_s: Number(values.seconds) },
    base,
  );
  console.log(JSON.stringify(r.json, null, 2));
} else {
  const r = await internalCall("/health", {}, base);
  if (r.http !== 200) {
    console.error(JSON.stringify(r.json));
    process.exitCode = 1;
  } else {
    const j = r.json as {
      scopes: Array<{
        scope: string;
        state: string;
        ramp_fraction: number | null;
        error_rate: number | null;
        window: { requests: number; failures: number };
        latency_ms: { p50: number | null; p95: number | null; p99: number | null };
      }>;
      recent_transitions: Array<{
        occurred_at: string;
        scope: string;
        from: string;
        to: string;
        reason: string;
      }>;
      active_windows: unknown[];
      worker: unknown;
    };
    console.log("scope                     state      ramp   req  fail  err%    p50/p95/p99 ms");
    for (const s of j.scopes)
      console.log(
        `${s.scope.padEnd(25)} ${s.state.padEnd(10)} ${String(s.ramp_fraction ?? "-").padEnd(6)} ${String(s.window.requests).padStart(4)} ${String(s.window.failures).padStart(5)}  ${s.error_rate === null ? "  -  " : (s.error_rate * 100).toFixed(1).padStart(5)}   ${s.latency_ms.p50 ?? "-"}/${s.latency_ms.p95 ?? "-"}/${s.latency_ms.p99 ?? "-"}`,
      );
    if (!j.scopes.length) console.log("(no traffic since the server started)");
    console.log("\nrecent transitions:");
    for (const t of j.recent_transitions)
      console.log(`  ${t.occurred_at} ${t.scope} ${t.from} -> ${t.to} (${t.reason})`);
    console.log(`\nactive simulation windows: ${JSON.stringify(j.active_windows)}`);
    console.log(`worker: ${JSON.stringify(j.worker)}`);
  }
}
