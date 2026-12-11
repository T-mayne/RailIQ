import { afterEach, describe, expect, it } from "vitest";
import { LAB_LIMITS } from "../../lib/experiments/lab.ts";
import {
  BASE,
  get,
  makeHarness,
  NOVA,
  OTHER,
  sessionHeader,
  TEST_DATABASE_URL,
  type Harness,
  type StoreKind,
} from "../fixtures/api.ts";

/**
 * M8b experiments API on every PaymentStore: role gates, bounded lab requests, one job per
 * workspace, progress → completed with stored arms, cancellation recorded, identical requests
 * deduplicated, rate limit, restart recovery, export, scope isolation.
 */
const KINDS: Array<{ kind: StoreKind; enabled: boolean }> = [
  { kind: "memory", enabled: true },
  { kind: "postgres", enabled: Boolean(TEST_DATABASE_URL) },
];
const ORIGIN = "http://localhost";
/** Response bodies are asserted structurally (same convention as the shared fixtures). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const SMALL = {
  scenario_id: "normal",
  size: 200,
  seeds: [1],
  arms: [{ strategy: "static_failover" }, { strategy: "expected_contribution" }],
};

for (const { kind, enabled } of KINDS) {
  describe.skipIf(!enabled)(`M8b experiments API (${kind} store)`, () => {
    let h: Harness;
    afterEach(async () => {
      await h?.close();
    });

    const as = (userId: string, method: string, path: string, body?: unknown, origin = ORIGIN) =>
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          cookie: sessionHeader(h, userId),
          ...(origin ? { origin } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    const call = async (req: Request) => {
      const res = await h.handler(req);
      const text = await res.text();
      let body: Json;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      return { status: res.status, body, headers: res.headers };
    };

    it("roles: viewers read options but cannot start; API keys cannot start; CSRF origin enforced", async () => {
      h = await makeHarness(kind, { credentialCount: 20, experiments: true });
      const opts = await call(as("usr_demo_viewer", "GET", "/experiments/options"));
      expect(opts.status).toBe(200);
      expect(opts.body.limits.max_size).toBe(LAB_LIMITS.max_size);
      expect(opts.body.scenarios.map((s: Json) => s.scenario_id)).toContain("psp_a_outage");
      expect((await call(as("usr_demo_viewer", "POST", "/experiments", SMALL))).status).toBe(403);
      const viaKey = await call(
        new Request(`${BASE}/experiments`, {
          method: "POST",
          headers: { authorization: `Bearer ${h.key}`, "content-type": "application/json" },
          body: JSON.stringify(SMALL),
        }),
      );
      expect(viaKey.status).toBe(403);
      const noOrigin = await call(as("usr_demo_analyst", "POST", "/experiments", SMALL, ""));
      expect(noOrigin.status).toBe(403);
      expect((await call(as("usr_demo_viewer", "GET", "/experiments"))).body.data).toEqual([]);
    });

    it("rejects requests outside the lab bounds and unsafe comparators", async () => {
      h = await makeHarness(kind, { credentialCount: 20, experiments: true });
      const bad = async (body: unknown) => {
        const r = await call(as("usr_demo_analyst", "POST", "/experiments", body));
        expect(r.status).toBe(400);
        expect(r.body.error.details.problems.length).toBeGreaterThan(0);
      };
      await bad({ ...SMALL, size: LAB_LIMITS.max_size + 1 });
      await bad({ ...SMALL, seeds: [1, 2, 3, 4] });
      await bad({ ...SMALL, seeds: [1, 1] });
      await bad({ ...SMALL, scenario_id: "mystery" });
      await bad({ ...SMALL, arms: [{ strategy: "static_failover" }] });
      await bad({ ...SMALL, arms: [{ strategy: "least_cost" }, { strategy: "least_cost" }] });
      await bad({ ...SMALL, baseline: 5 });
      await bad({
        ...SMALL,
        arms: [{ strategy: "static_failover", naive_resubmit: true }, { strategy: "least_cost" }],
      });
    });

    it("start → progress → completed with stored arms; identical request deduplicated; export; scoped", async () => {
      h = await makeHarness(kind, { credentialCount: 20, experiments: true });
      const start = await call(as("usr_demo_analyst", "POST", "/experiments", SMALL));
      expect(start.status).toBe(202);
      const id = start.body.experiment_id as string;
      expect(id).toMatch(/^exp_lab_normal_[0-9a-f]{12}$/);
      const second = await call(
        as("usr_demo_admin", "POST", "/experiments", { ...SMALL, size: 300 }),
      );
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe("experiment_running");
      const during = await call(as("usr_demo_viewer", "GET", `/experiments/${id}`));
      expect(during.body.status).toBe("running");
      expect(during.body.progress.total).toBe(2);

      await h.jobs!.settled(id);
      const done = await call(as("usr_demo_viewer", "GET", `/experiments/${id}`));
      expect(done.body).toMatchObject({ status: "completed", kind: "lab", progress: null });
      expect(done.body.created_by).toBe("usr_demo_analyst");
      expect(done.body.arms.map((a: Json) => a.arm_id).sort()).toEqual([
        "ec_r1_b1_smoothed_v1",
        "sf_r1_b1_smoothed_v1",
      ]);
      expect(done.body.arms[0].metrics.requests).toBe(200);
      expect(done.body.comparisons.length).toBeGreaterThan(0);
      expect(done.body.manifest.software.commit).toBe("test");

      const again = await call(as("usr_demo_analyst", "POST", "/experiments", SMALL));
      expect(again).toMatchObject({ status: 200, body: { experiment_id: id, existing: true } });

      const csv = await call(as("usr_demo_viewer", "GET", `/experiments/${id}/export?format=csv`));
      expect(csv.status).toBe(200);
      expect(csv.headers.get("content-type")).toMatch(/text\/csv/);
      const lines = String(csv.body).trim().split("\n");
      expect(lines).toHaveLength(3);
      expect(lines[0]).toContain("share_psp_a");
      const js = await call(as("usr_demo_viewer", "GET", `/experiments/${id}/export?format=json`));
      expect(js.body.arms).toHaveLength(2);

      const audit = await h.store.listAudit(NOVA, 20);
      expect(audit.find((a) => a.action === "experiment.start")?.entity).toBe(id);
      const list = await call(as("usr_demo_viewer", "GET", "/experiments?kind=lab"));
      expect(list.body.data.map((e: Json) => e.experiment_id)).toEqual([id]);

      // another merchant sees nothing
      expect((await call(as("usr_other_admin", "GET", `/experiments/${id}`))).status).toBe(404);
      expect(
        (await call(as("usr_other_admin", "GET", `/experiments/${id}/export?format=csv`))).status,
      ).toBe(404);
      expect((await call(as("usr_other_admin", "GET", "/experiments"))).body.data).toEqual([]);
      expect((await h.handler(get(`/experiments/${id}`, h.otherKey))).status).toBe(404);
    }, 60_000);

    it("cancel records 'cancelled'; an identical ended run is never overwritten", async () => {
      h = await makeHarness(kind, { credentialCount: 20, experiments: true });
      const big = {
        scenario_id: "normal",
        size: LAB_LIMITS.max_size,
        seeds: [1, 2, 3],
        arms: [{ strategy: "static_failover" }, { strategy: "least_cost" }],
      };
      const start = await call(as("usr_demo_analyst", "POST", "/experiments", big));
      expect(start.status).toBe(202);
      const id = start.body.experiment_id as string;
      expect((await call(as("usr_demo_viewer", "POST", `/experiments/${id}/cancel`))).status).toBe(
        403,
      );
      const c = await call(as("usr_demo_analyst", "POST", `/experiments/${id}/cancel`));
      expect(c.status).toBe(202);
      await h.jobs!.settled(id);
      const row = await h.store.getExperiment(NOVA, id);
      expect(row).toMatchObject({ status: "cancelled", error: "cancelled" });
      expect((await call(as("usr_demo_analyst", "POST", `/experiments/${id}/cancel`))).status).toBe(
        409,
      );
      const rerun = await call(as("usr_demo_analyst", "POST", "/experiments", big));
      expect(rerun.status).toBe(409);
      expect(rerun.body.error.code).toBe("experiment_exists");
      const audit = await h.store.listAudit(NOVA, 20);
      expect(audit.map((a) => a.action)).toContain("experiment.cancel");
    }, 60_000);

    it("rate limit per workspace per hour, and restart recovery marks running rows failed", async () => {
      h = await makeHarness(kind, { credentialCount: 20, experiments: true });
      const now = h.clock.now().toISOString();
      const row = (n: number, status: "completed" | "running") => ({
        ...NOVA,
        experiment_id: `exp_lab_seeded_${n.toString().padStart(12, "0")}`,
        experiment_key: "lab_seeded",
        kind: "lab" as const,
        title: "seeded",
        definition: {},
        definition_sha256: "0".repeat(64),
        status,
        manifest: {},
        comparisons: [],
        error: null,
        created_by: "test",
        created_at: now,
        completed_at: status === "running" ? null : now,
      });
      for (let i = 0; i < LAB_LIMITS.max_starts_per_hour; i++)
        await h.store.insertExperiment(row(i, i === 0 ? "running" : "completed"));
      const limited = await call(as("usr_demo_analyst", "POST", "/experiments", SMALL));
      expect(limited.status).toBe(429);
      expect(limited.body.error.retryable).toBe(true);
      // another workspace is unaffected by NOVA's count (it has no jobs in progress either)
      expect(await h.store.listExperiments(OTHER, 5)).toEqual([]);

      const failed = await h.jobs!.recoverInterrupted(new Date().toISOString());
      expect(failed).toEqual([row(0, "running").experiment_id]);
      const r = await h.store.getExperiment(NOVA, failed[0]!);
      expect(r).toMatchObject({ status: "failed" });
      expect(r!.error).toMatch(/restarted/);
      expect(r!.completed_at).not.toBeNull();
    });
  });
}
