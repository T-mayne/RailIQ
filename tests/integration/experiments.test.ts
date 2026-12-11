import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_LATENCY_PATH,
  DEFAULT_MODEL_PATH,
  loadLatencyFile,
  loadModelFile,
} from "../../lib/estimation/model-file.ts";
import { NOVACOMMERCE_V1 } from "../../lib/config/merchant.ts";
import {
  ExperimentDefinition,
  definitionHash,
  experimentIdFor,
} from "../../lib/experiments/definition.ts";
import { REFERENCE_EXPERIMENTS } from "../../lib/experiments/catalog.ts";
import { pairedDifference, tCritical975 } from "../../lib/experiments/stats.ts";
import { PolicyDraft } from "../../lib/policies/policy.ts";
import type { AttemptRow } from "../../lib/store/types.ts";
import { runAndStore, runExperiment, type RunnerDeps } from "../../simulator/lab/runner.ts";
import {
  makeHarness,
  NOVA,
  OTHER,
  TEST_DATABASE_URL,
  type Harness,
  type StoreKind,
} from "../fixtures/api.ts";

const deps = (extra: Partial<RunnerDeps> = {}): RunnerDeps => ({
  model: loadModelFile(DEFAULT_MODEL_PATH, NOVACOMMERCE_V1.no_history_approval_probability!),
  latency: loadLatencyFile(DEFAULT_LATENCY_PATH),
  software: { commit: "test", dirty: true },
  ...extra,
});

const small = (over: Partial<ExperimentDefinition> = {}): ExperimentDefinition =>
  ExperimentDefinition.parse({
    experiment_key: "test_small",
    version: "experiment.v1",
    title: "test",
    question: "test",
    scenario_id: "psp_a_outage",
    pricing_book: "v1",
    population: { size: 400, start: "2026-11-12T13:30:00.000Z", days: 1 },
    seeds: [7, 8],
    baseline_arm: "static",
    arms: [
      {
        arm_id: "static",
        label: "static",
        strategy: "static_failover",
        retry_budget: 1,
        breaker: true,
      },
      {
        arm_id: "rr",
        label: "round robin",
        strategy: "round_robin",
        retry_budget: 1,
        breaker: true,
      },
    ],
    margin_bps: 3000,
    capture_share: 0.9,
    authentication_completion: 0.8,
    ...over,
  });

/** Strip wall-clock fields; everything else must be bit-identical between runs. */
const stable = (r: Awaited<ReturnType<typeof runExperiment>>) => ({
  ...r,
  manifest: { ...r.manifest, started_at: null, finished_at: null },
  arms: r.arms.map((a) => ({ ...a, per_seed: a.per_seed.map((s) => ({ ...s, wall_ms: 0 })) })),
});

describe("M8 experiment definitions and statistics", () => {
  it("every reference definition is valid; ids follow the definition hash", () => {
    for (const d of Object.values(REFERENCE_EXPERIMENTS)) {
      expect(() => ExperimentDefinition.parse(d)).not.toThrow();
      expect(experimentIdFor(d)).toBe(`exp_${d.experiment_key}_${definitionHash(d).slice(0, 12)}`);
    }
    expect(definitionHash(small())).toBe(definitionHash(small()));
    expect(definitionHash(small({ seeds: [7, 9] }))).not.toBe(definitionHash(small()));
  });

  it("rejects a baseline that is not an arm, duplicate arms and duplicate seeds", () => {
    expect(() => ExperimentDefinition.parse({ ...small(), baseline_arm: "nope" })).toThrow();
    expect(() => ExperimentDefinition.parse({ ...small(), seeds: [1, 1] })).toThrow();
    expect(() =>
      ExperimentDefinition.parse({ ...small(), arms: [small().arms[0], small().arms[0]] }),
    ).toThrow();
  });

  it("paired differences: hand-computed mean, sd and t interval; no interval with one seed", () => {
    const d = pairedDifference([0.95, 0.93, 0.94], [0.9, 0.91, 0.92]);
    expect(d.per_seed.map((x) => +x.toFixed(10))).toEqual([0.05, 0.02, 0.02]);
    expect(d.mean).toBeCloseTo(0.03, 12);
    expect(d.sd).toBeCloseTo(Math.sqrt(0.0003), 12); // ((0.02²+0.01²+0.01²)/2)
    const half = (tCritical975(2) * Math.sqrt(0.0003)) / Math.sqrt(3);
    expect(d.ci95![0]).toBeCloseTo(0.03 - half, 12);
    expect(d.ci95![1]).toBeCloseTo(0.03 + half, 12);
    expect(d.excludes_zero).toBe(false); // wide interval with n = 3
    expect(pairedDifference([1], [0.5])).toMatchObject({ mean: 0.5, sd: null, ci95: null });
    expect(() => pairedDifference([1, 2], [1])).toThrow();
  });
});

describe("M8 experiment runner (in-memory arms)", () => {
  it("same definition + seed + software gives identical populations and identical metrics", async () => {
    const a = await runExperiment(small(), deps());
    const b = await runExperiment(small(), deps());
    expect(stable(b)).toEqual(stable(a));
    // every arm of a seed saw the same population
    for (const seed of [7, 8]) {
      const hashes = a.arms.map((x) => x.per_seed.find((s) => s.seed === seed)!.population_sha256);
      expect(new Set(hashes).size).toBe(1);
    }
    expect(
      a.comparisons.find((c) => c.arm_id === "rr" && c.metric === "request_auth_rate"),
    ).toBeDefined();
  }, 60_000);

  it("arms are isolated: running them in the opposite order changes nothing", async () => {
    const forward = await runExperiment(small(), deps());
    const reversed = await runExperiment(
      small({ arms: [...small().arms].reverse(), baseline_arm: "static" }),
      deps(),
    );
    for (const arm of ["static", "rr"]) {
      const f = forward.arms.find((x) => x.arm_id === arm)!.per_seed.map((s) => s.metrics);
      const r = reversed.arms.find((x) => x.arm_id === arm)!.per_seed.map((s) => s.metrics);
      expect(r).toEqual(f);
    }
  }, 60_000);

  it("common random numbers: a request routed to the same processor in two arms gets the same outcome", async () => {
    const first = new Map<string, Map<string, AttemptRow>>(); // arm -> payment -> first attempt
    await runExperiment(
      small({ scenario_id: "normal", seeds: [3] }),
      deps({
        onArmFinished: async ({ arm, store }) => {
          const m = new Map<string, AttemptRow>();
          for (const f of await store.listPaymentFacts(
            { merchant_id: "merchant_nova", environment: "simulation" },
            {},
          )) {
            const atts = await store.listAttempts(
              { merchant_id: "merchant_nova", environment: "simulation" },
              f.payment_id,
            );
            if (atts[0] && atts[0].status !== "intent_recorded") m.set(f.payment_id, atts[0]);
          }
          first.set(arm.arm_id, m);
        },
      }),
    );
    const s = first.get("static")!;
    const r = first.get("rr")!;
    let same = 0;
    for (const [id, a] of s) {
      const b = r.get(id);
      if (!b || b.processor_id !== a.processor_id) continue;
      same++;
      expect([b.status, b.normalized_reason, b.latency_ms]).toEqual([
        a.status,
        a.normalized_reason,
        a.latency_ms,
      ]);
    }
    expect(same).toBeGreaterThan(50); // enough overlap for the check to mean something
  }, 60_000);

  it("naive resubmission is measured by the evaluator and exists only in the runner", async () => {
    const r = await runExperiment(
      small({
        seeds: [5],
        baseline_arm: "static",
        arms: [
          small().arms[0]!,
          {
            arm_id: "naive",
            label: "naive",
            strategy: "static_failover",
            retry_budget: 0,
            breaker: true,
            estimator: "smoothed",
            naive_resubmit: true,
          },
        ],
      }),
      deps(),
    );
    const naive = r.arms.find((a) => a.arm_id === "naive")!.per_seed[0]!.metrics;
    expect(naive.resubmissions).toBeGreaterThan(0);
    expect(naive.payments).toBe(naive.requests + naive.resubmissions);
    // No API/policy path can switch it on: policies are strict and lib/api never mentions it.
    expect(PolicyDraft.safeParse({ ...validPolicy, naive_resubmit: true }).success).toBe(false);
    const apiFiles = readdirSync("lib/api").map((f) => join("lib/api", f));
    for (const f of apiFiles)
      if (statSync(f).isFile()) expect(readFileSync(f, "utf8")).not.toMatch(/naive/i);
  }, 60_000);
});

const validPolicy = {
  strategy: "static_failover",
  margin_bps: 3000,
  allowed_processors: ["psp_a"],
  retry_budget: 1,
};

const KINDS: Array<{ kind: StoreKind; enabled: boolean }> = [
  { kind: "memory", enabled: true },
  { kind: "postgres", enabled: Boolean(TEST_DATABASE_URL) },
];

for (const { kind, enabled } of KINDS) {
  describe.skipIf(!enabled)(`M8 experiment storage (${kind} store)`, () => {
    let h: Harness;
    afterEach(async () => {
      await h?.close();
    });

    it("records running → arms → completed; finished experiments are immutable and scoped", async () => {
      h = await makeHarness(kind, { credentialCount: 5 });
      const def = small({ seeds: [11] });
      const result = await runAndStore(def, deps(), {
        store: h.store,
        scope: NOVA,
        kind: "reference",
        createdBy: "test",
      });
      const row = await h.store.getExperiment(NOVA, result.experiment_id);
      expect(row).toMatchObject({ status: "completed", kind: "reference", error: null });
      expect(row!.definition_sha256).toBe(definitionHash(def));
      expect(row!.comparisons).toHaveLength(result.comparisons.length);
      const arms = await h.store.listExperimentArms(NOVA, result.experiment_id);
      expect(arms.map((a) => `${a.arm_id}:${a.seed}`).sort()).toEqual(["rr:11", "static:11"]);
      expect(arms.find((a) => a.arm_id === "static")!.metrics).toEqual(
        JSON.parse(
          JSON.stringify(result.arms.find((a) => a.arm_id === "static")!.per_seed[0]!.metrics),
        ),
      );
      await expect(
        h.store.finishExperiment(
          result.experiment_id,
          { status: "failed", manifest: {}, comparisons: [], error: "x" },
          new Date().toISOString(),
        ),
      ).rejects.toThrow(/immutable/);
      // the same definition is stored once (same definition = same id)
      await expect(
        runAndStore(def, deps(), {
          store: h.store,
          scope: NOVA,
          kind: "reference",
          createdBy: "t",
        }),
      ).rejects.toThrow();
      expect(await h.store.getExperiment(OTHER, result.experiment_id)).toBeNull();
      expect(await h.store.listExperimentArms(OTHER, result.experiment_id)).toEqual([]);
      expect((await h.store.listExperiments(NOVA, 10)).map((e) => e.experiment_id)).toContain(
        result.experiment_id,
      );
    }, 60_000);

    it("a cancelled run is recorded as cancelled with the arms finished so far", async () => {
      h = await makeHarness(kind, { credentialCount: 5 });
      const ac = new AbortController();
      const def = small({ seeds: [12], experiment_key: "test_cancel" });
      await expect(
        runAndStore(def, deps({ signal: ac.signal, onArmResult: () => ac.abort() }), {
          store: h.store,
          scope: NOVA,
          kind: "lab",
          createdBy: "usr_test",
        }),
      ).rejects.toThrow(/cancelled/);
      const row = await h.store.getExperiment(NOVA, experimentIdFor(def));
      expect(row).toMatchObject({ status: "cancelled", error: "cancelled" });
      expect(row!.completed_at).not.toBeNull();
      expect(await h.store.listExperimentArms(NOVA, experimentIdFor(def))).toHaveLength(1);
    }, 60_000);
  });
}

describe("M8b lab definitions", () => {
  it("every lab scenario exists in the simulator library and lab arms build valid definitions", async () => {
    const { SCENARIOS } = await import("../../simulator/scenarios/library.ts");
    const { LAB_SCENARIOS, labDefinition } = await import("../../lib/experiments/lab.ts");
    for (const id of Object.keys(LAB_SCENARIOS)) expect(SCENARIOS).toHaveProperty(id);
    const d = labDefinition({
      scenario_id: "psp_a_outage",
      size: 500,
      seeds: [4, 5],
      arms: [
        { strategy: "static_primary", retry_budget: 0, breaker: false },
        { strategy: "expected_contribution", pricing_book: "b_increase", estimator: "raw" },
      ],
      baseline: 0,
    });
    expect(d.baseline_arm).toBe("sp_r0_b0_smoothed_v1");
    expect(d.arms[1]!.arm_id).toBe("ec_r1_b1_raw_b_increase");
    expect(d.arms.every((a) => a.naive_resubmit === false)).toBe(true);
    expect(d.population.start).toBe("2026-11-12T00:00:00.000Z");
  });
});
