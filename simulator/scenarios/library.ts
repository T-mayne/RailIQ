import type { Scenario } from "./scenario.ts";

/**
 * Named, versioned scenarios for the experiment lab and simulator QA (spec §06, §14, §16, §18).
 * Times are on the NovaCommerce 30-day window (2026-11-01 .. 2026-12-01 UTC).
 * Magnitudes are invented assumptions.
 *
 * Fee-change scenarios are deliberately absent: fees are router-visible pricing configuration
 * and arrive with the pricing engine in M4 (see DECISIONS.md ADR-014).
 */

export const SCENARIOS = {
  normal: {
    scenario_id: "normal",
    version: "scenario.normal.v1",
    seed: 42,
  },

  /** PSP A hard outage for 2 hours, then recovers. Spec §14 demo. */
  psp_a_outage: {
    scenario_id: "psp_a_outage",
    version: "scenario.psp_a_outage.v1",
    seed: 42,
    windows: [
      {
        name: "psp_a_full_outage",
        provider: "psp_a",
        start: "2026-11-12T14:00:00.000Z",
        end: "2026-11-12T16:00:00.000Z",
        conditions: { outage: true },
      },
    ],
  },

  /** PSP A degraded only for UK traffic: elevated technical errors and latency. */
  psp_a_uk_degradation: {
    scenario_id: "psp_a_uk_degradation",
    version: "scenario.psp_a_uk_degradation.v1",
    seed: 42,
    windows: [
      {
        name: "psp_a_uk_partial_degradation",
        provider: "psp_a",
        start: "2026-11-18T00:00:00.000Z",
        end: "2026-11-19T00:00:00.000Z",
        scope: { issuer_country: ["GB"] },
        conditions: { technical_error_multiplier: 24, latency_multiplier: 2.5 },
      },
    ],
  },

  /** Latency spike on PSP B (slow but not failing): exercises timeouts / unknown outcomes. */
  psp_b_latency_spike: {
    scenario_id: "psp_b_latency_spike",
    version: "scenario.psp_b_latency_spike.v1",
    seed: 42,
    windows: [
      {
        name: "psp_b_latency_x8",
        provider: "psp_b",
        start: "2026-11-20T10:00:00.000Z",
        end: "2026-11-20T12:00:00.000Z",
        conditions: { latency_multiplier: 8 },
      },
    ],
  },

  /** Black-Friday-like capacity constraint on PSP C. */
  psp_c_capacity_black_friday: {
    scenario_id: "psp_c_capacity_black_friday",
    version: "scenario.psp_c_capacity_black_friday.v1",
    seed: 42,
    windows: [
      {
        name: "psp_c_capacity_limit",
        provider: "psp_c",
        start: "2026-11-27T00:00:00.000Z",
        end: "2026-11-28T00:00:00.000Z",
        conditions: { capacity_per_minute: 3 },
      },
    ],
  },

  /** Correlated incident: every provider has elevated errors (e.g. shared network issue). */
  correlated_outage: {
    scenario_id: "correlated_outage",
    version: "scenario.correlated_outage.v1",
    seed: 42,
    windows: [
      {
        name: "all_providers_outage",
        provider: "*",
        start: "2026-11-22T03:00:00.000Z",
        end: "2026-11-22T03:30:00.000Z",
        conditions: { outage: true },
      },
    ],
  },

  /**
   * Drift (spec §16): PSP B starts best for UK Mastercard, then deteriorates by 8pp from a
   * hidden time while PSP A improves by 4pp. The router must discover this from observations.
   */
  uk_mastercard_drift: {
    scenario_id: "uk_mastercard_drift",
    version: "scenario.uk_mastercard_drift.v1",
    seed: 42,
    windows: [
      {
        name: "psp_b_uk_mc_deteriorates",
        provider: "psp_b",
        start: "2026-11-15T00:00:00.000Z",
        end: "2026-12-01T00:00:00.000Z",
        scope: { issuer_country: ["GB"], card_network: ["mastercard"] },
        conditions: { approval_shift: -0.08 },
      },
      {
        name: "psp_a_uk_mc_improves",
        provider: "psp_a",
        start: "2026-11-15T00:00:00.000Z",
        end: "2026-12-01T00:00:00.000Z",
        scope: { issuer_country: ["GB"], card_network: ["mastercard"] },
        conditions: { approval_shift: 0.04 },
      },
    ],
  },

  /** Reverse drift control: B improves further. RailIQ should not "need" to switch. */
  uk_mastercard_reverse_drift: {
    scenario_id: "uk_mastercard_reverse_drift",
    version: "scenario.uk_mastercard_reverse_drift.v1",
    seed: 42,
    windows: [
      {
        name: "psp_b_uk_mc_improves",
        provider: "psp_b",
        start: "2026-11-15T00:00:00.000Z",
        end: "2026-12-01T00:00:00.000Z",
        scope: { issuer_country: ["GB"], card_network: ["mastercard"] },
        conditions: { approval_shift: 0.02 },
      },
    ],
  },

  /** Webhook disruption: delayed, duplicated and partly dropped provider events. */
  event_delivery_disruption: {
    scenario_id: "event_delivery_disruption",
    version: "scenario.event_delivery_disruption.v1",
    seed: 42,
    providers: {
      psp_a: { event_delay_multiplier: 20, event_duplicate_rate: 0.25, event_drop_rate: 0.05 },
    },
  },
} satisfies Record<string, Scenario>;

export type ScenarioName = keyof typeof SCENARIOS;
