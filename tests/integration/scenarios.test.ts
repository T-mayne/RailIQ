import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../lib/clock.ts";
import { SCENARIOS } from "../../simulator/scenarios/library.ts";
import { resolveConditions, type Scenario } from "../../simulator/scenarios/scenario.ts";
import {
  authRequestFor,
  credentialFor,
  makeProcessor,
  servablePayment,
  smallPopulation,
} from "../fixtures/world.ts";

const at = (iso: string) => new Date(iso);
const GB_MC = { issuer_country: "GB", currency: "GBP", card_network: "mastercard" } as const;
const US_VISA = { issuer_country: "US", currency: "USD", card_network: "visa" } as const;

describe("scenario condition resolution", () => {
  const s: Scenario = {
    scenario_id: "t",
    version: "t.v1",
    seed: 1,
    providers: { psp_a: { technical_error_multiplier: 2, latency_multiplier: 1.5 } },
    windows: [
      {
        name: "w1",
        provider: "psp_a",
        start: "2026-11-10T00:00:00.000Z",
        end: "2026-11-11T00:00:00.000Z",
        conditions: { technical_error_multiplier: 3, capacity_per_minute: 10 },
      },
      {
        name: "w2-uk-only",
        provider: "*",
        start: "2026-11-10T00:00:00.000Z",
        end: "2026-11-11T00:00:00.000Z",
        scope: { issuer_country: ["GB"] },
        conditions: { approval_shift: -0.05, capacity_per_minute: 4, outage: true },
      },
    ],
  };

  it("applies static conditions outside windows", () => {
    expect(resolveConditions(s, "psp_a", at("2026-11-09T12:00:00Z"), US_VISA)).toEqual({
      technical_error_multiplier: 2,
      latency_multiplier: 1.5,
    });
  });

  it("windows are [start, end) and combine: multipliers multiply, capacity takes the minimum", () => {
    const c = resolveConditions(s, "psp_a", at("2026-11-10T00:00:00Z"), US_VISA);
    expect(c.technical_error_multiplier).toBe(6);
    expect(c.capacity_per_minute).toBe(10);
    expect(resolveConditions(s, "psp_a", at("2026-11-11T00:00:00Z"), US_VISA)).toEqual({
      technical_error_multiplier: 2,
      latency_multiplier: 1.5,
    });
  });

  it("scoped windows apply only to matching traffic, and to every provider when provider is '*'", () => {
    const uk = resolveConditions(s, "psp_c", at("2026-11-10T06:00:00Z"), GB_MC);
    expect(uk).toMatchObject({ approval_shift: -0.05, capacity_per_minute: 4, outage: true });
    const us = resolveConditions(s, "psp_c", at("2026-11-10T06:00:00Z"), US_VISA);
    expect(us.outage).toBeUndefined();
  });

  it("a scoped window never applies to an unscoped (provider-wide) question", () => {
    expect(resolveConditions(s, "psp_c", at("2026-11-10T06:00:00Z")).outage).toBeUndefined();
  });
});

describe("scenario library drives real provider behaviour", () => {
  it("psp_a outage window: unavailable inside, normal outside; health reports it", async () => {
    const pop = smallPopulation();
    const clock = new VirtualClock("2026-11-12T14:30:00.000Z");
    const { processor } = makeProcessor(SCENARIOS.psp_a_outage, "psp_a", clock);
    const inside = servablePayment(pop, 0);
    const r1 = await processor.authorize(authRequestFor(pop, inside));
    expect(r1).toMatchObject({ outcome: "declined", normalized_reason: "processor_unavailable" });
    expect((await processor.getHealth()).status).toBe("outage");

    clock.advanceTo("2026-11-12T16:00:00.000Z");
    expect((await processor.getHealth()).status).toBe("operational");
    const after = servablePayment(pop, 1);
    const r2 = await processor.authorize(authRequestFor(pop, after));
    expect(r2.outcome === "declined" && r2.normalized_reason === "processor_unavailable").toBe(
      false,
    );
  });

  it("UK-scoped degradation slows UK traffic only, and is invisible to self-reported health", async () => {
    const pop = smallPopulation();
    const uk = pop.requests.filter((p) => {
      const c = credentialFor(pop, p);
      return (
        p.issuer_country === "GB" &&
        c.status === "active" &&
        c.compatible_providers.includes("psp_a") &&
        ["GBP", "USD"].includes(p.currency)
      );
    });
    const latencies = async (scenario: Scenario) => {
      const clock = new VirtualClock("2026-11-18T09:00:00.000Z");
      const { processor } = makeProcessor(scenario, "psp_a", clock);
      const out: number[] = [];
      for (const p of uk.slice(0, 40)) {
        const r = await processor.authorize(authRequestFor(pop, p));
        if (r.outcome !== "unknown") out.push(r.latency_ms);
      }
      return { out, health: (await processor.getHealth()).status };
    };
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const normal = await latencies(SCENARIOS.normal);
    const degraded = await latencies(SCENARIOS.psp_a_uk_degradation);
    expect(median(degraded.out)).toBeGreaterThan(2 * median(normal.out));
    expect(degraded.health).toBe("operational");
  });

  it("capacity limit rejects requests beyond the per-minute cap as processor_unavailable", async () => {
    const pop = smallPopulation();
    const clock = new VirtualClock("2026-11-27T10:00:00.000Z");
    const ids = [0, 1, 2, 3, 4].map((i) => servablePayment(pop, i, "psp_c"));
    const { processor } = makeProcessor(
      {
        ...SCENARIOS.psp_c_capacity_black_friday,
        injections: Object.fromEntries(
          ids.map((p) => [p.payment_id, { psp_c: { kind: "approve" } }]),
        ),
      },
      "psp_c",
      clock,
    );
    const outcomes: string[] = [];
    for (const p of ids) {
      // Each call advances the virtual clock by its latency (~hundreds of ms), so all five
      // requests land in the same virtual minute.
      const r = await processor.authorize(authRequestFor(pop, p, {}, "psp_c"));
      outcomes.push(r.outcome === "declined" ? r.raw_code : r.outcome);
    }
    // Requests 1–3 fit in the minute (latency < 1 min); 4 and 5 exceed the cap of 3.
    expect(outcomes.slice(0, 3)).toEqual(["authorized", "authorized", "authorized"]);
    expect(outcomes.slice(3)).toEqual(["429_capacity_exceeded", "429_capacity_exceeded"]);
  });

  it("correlated outage takes every provider down at once", async () => {
    const pop = smallPopulation();
    for (const provider of ["psp_a", "psp_b", "psp_c"] as const) {
      const clock = new VirtualClock("2026-11-22T03:10:00.000Z");
      const { processor } = makeProcessor(SCENARIOS.correlated_outage, provider, clock);
      const r = await processor.authorize(
        authRequestFor(pop, servablePayment(pop, 0, provider), {}, provider),
      );
      expect(r).toMatchObject({ outcome: "declined", normalized_reason: "processor_unavailable" });
    }
  });

  it("drift shifts the hidden UK Mastercard target from the hidden change time onward", () => {
    const pop = smallPopulation();
    const { world } = makeProcessor(SCENARIOS.uk_mastercard_drift);
    const p = pop.requests.find(
      (x) =>
        x.issuer_country === "GB" &&
        x.card_network === "mastercard" &&
        x.amount_reporting_minor < 25_000,
    )!;
    const c = credentialFor(pop, p);
    const before = at("2026-11-14T23:59:59Z");
    const after = at("2026-11-15T00:00:00Z");
    const b0 = world.targetApproval(c, "psp_b", p.amount_minor, p.currency, before);
    const b1 = world.targetApproval(c, "psp_b", p.amount_minor, p.currency, after);
    const a0 = world.targetApproval(c, "psp_a", p.amount_minor, p.currency, before);
    const a1 = world.targetApproval(c, "psp_a", p.amount_minor, p.currency, after);
    expect(b1 - b0).toBeCloseTo(-0.08, 6);
    expect(a1 - a0).toBeCloseTo(0.04, 6);
    // Unscoped traffic is untouched.
    const us = pop.requests.find((x) => x.issuer_country === "US")!;
    const uc = credentialFor(pop, us);
    expect(world.targetApproval(uc, "psp_b", us.amount_minor, us.currency, after)).toBe(
      world.targetApproval(uc, "psp_b", us.amount_minor, us.currency, before),
    );
  });

  it("drift keeps the no-double-counting identity: (1 − q)·p_i = target_i", () => {
    const pop = smallPopulation();
    const { world } = makeProcessor(SCENARIOS.uk_mastercard_drift);
    const t = at("2026-11-20T00:00:00Z");
    for (const p of pop.requests.filter((x) => x.issuer_country === "GB").slice(0, 100)) {
      const c = credentialFor(pop, p);
      const q = world.sharedDeclineProbability(c, p.amount_minor, p.currency, t);
      for (const prov of ["psp_a", "psp_b", "psp_c"] as const) {
        const target = world.targetApproval(c, prov, p.amount_minor, p.currency, t);
        const pi = target / (1 - q);
        expect(pi).toBeLessThanOrEqual(1);
        expect((1 - q) * pi).toBeCloseTo(target, 10);
      }
    }
  });
});

describe("shared-decline budget includes blocked cards (ADR-011)", () => {
  it("the probability ceiling guarantees q ≥ blocked-card rate, so q' is never negative", async () => {
    const { BLOCKED_CREDENTIAL_RATE, PROBABILITY_CEILING, SHARED_DECLINE_FRACTION } =
      await import("../../simulator/hidden/behavior.ts");
    expect(SHARED_DECLINE_FRACTION * (1 - PROBABILITY_CEILING)).toBeGreaterThanOrEqual(
      BLOCKED_CREDENTIAL_RATE - 1e-12,
    );
  });

  it("population shared-decline frequency matches q (blocked + other conditions), not q + blocked", () => {
    const pop = smallPopulation();
    const { world } = makeProcessor();
    let expected = 0;
    let observed = 0;
    for (const p of pop.requests) {
      const c = credentialFor(pop, p);
      expected += world.sharedDeclineProbability(c, p.amount_minor, p.currency);
      if (world.sharedCondition(p.payment_id, c, p.amount_minor, p.currency) !== null) observed++;
    }
    // 2,000 payments, q ≈ 2–4%: expect ~40–80 shared declines; allow 4 SD of Poisson noise.
    expect(Math.abs(observed - expected)).toBeLessThan(4 * Math.sqrt(expected) + 3);
  });
});
