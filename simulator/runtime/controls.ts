import type {
  ConditionPreset,
  SimulationControls,
  SimulatorScenario,
} from "../../lib/api/ops-api.ts";
import type { Injection, ProviderConditions } from "../scenarios/scenario.ts";
import type { LocalSimulation } from "./local-world.ts";

/**
 * Adapter from RailIQ's narrow `SimulationControls` port (lib/api/ops-api.ts) to the local
 * simulated world. Preset and scenario definitions live here, on the simulator side: the
 * engine only ever sees preset NAMES, never the hidden multipliers.
 */
export const CONDITION_PRESET_DEFS: Record<ConditionPreset, ProviderConditions> = {
  outage: { outage: true },
  degraded: { technical_error_multiplier: 24, latency_multiplier: 2.5 },
  slow: { latency_multiplier: 40 },
};

export const SCENARIO_INJECTIONS: Record<SimulatorScenario, Injection> = {
  provider_outage: { kind: "provider_outage" },
  technical_failure: { kind: "technical_failure" },
  insufficient_funds: { kind: "shared_issuer_decline", reason: "insufficient_funds" },
  suspected_fraud: { kind: "shared_issuer_decline", reason: "suspected_fraud" },
  authentication_required: { kind: "authentication_required" },
  timeout_after_approval: { kind: "approved_then_response_lost" },
  request_lost: { kind: "request_lost" },
};

export function simulationControls(sim: LocalSimulation): SimulationControls {
  const view = (w: { name: string; provider: string; start: string; end: string }) => ({
    name: w.name,
    provider: w.provider as never,
    start: w.start,
    end: w.end,
  });
  return {
    activeWindows: () => sim.activeWindows().map(view),
    startCondition: (provider, preset, durationMs) =>
      view(
        sim.startWindow(provider, CONDITION_PRESET_DEFS[preset], durationMs, `manual_${preset}`),
      ),
    clearConditions: () => sim.clearWindows(),
    bindScenario: (paymentId, scenario) =>
      sim.bindPaymentInjection(paymentId, SCENARIO_INJECTIONS[scenario]),
  };
}
