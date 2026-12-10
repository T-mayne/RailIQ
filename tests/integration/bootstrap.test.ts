import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { RoutingObservation } from "../../lib/estimation/observations.ts";
import { BOOTSTRAP, generateBootstrap } from "../../scripts/bootstrap-observations.ts";

/** Locked hash of the 30k October bootstrap (seed 42, world v2, capabilities v1, pricing v1). */
const LOCKED_SHA256 = "20c652f34894235aaf31d2eab5259b3c55b2b16d8eff9643e5eed7af1311c53c";

describe("bootstrap observations (M4)", () => {
  let obs: RoutingObservation[];
  let noRoute: number;
  beforeAll(async () => {
    ({ observations: obs, noRoute } = await generateBootstrap().run());
  }, 60_000);

  it("is byte-reproducible (locked dataset hash) and accounts for all 30,000 requests", () => {
    const jsonl = obs.map((o) => JSON.stringify(o)).join("\n") + "\n";
    expect(createHash("sha256").update(jsonl).digest("hex")).toBe(LOCKED_SHA256);
    expect(obs.length + noRoute).toBe(BOOTSTRAP.requests);
  });

  it("is October-only, so it never overlaps the November evaluation period", () => {
    expect(
      obs.every(
        (o) =>
          o.created_at >= "2026-10-01T00:00:00.000Z" && o.created_at < "2026-11-01T00:00:00.000Z",
      ),
    ).toBe(true);
    expect(obs.every((o) => o.payment_id.startsWith("pay_boot_"))).toBe(true);
  });

  it("stores exactly one chosen, eligible route per request with propensity 1/k", () => {
    expect(new Set(obs.map((o) => o.payment_id)).size).toBe(obs.length);
    for (const o of obs) {
      expect(o.eligible_processors).toContain(o.processor_id);
      expect(o.allocation_probability).toBeCloseTo(1 / o.eligible_processors.length, 12);
    }
  });

  it("allocates evenly within every stratum (permuted blocks: counts differ by at most 1)", () => {
    const strata = new Map<string, Map<string, number>>();
    for (const o of obs) {
      const key = `${o.issuer_country}|${o.card_network}|${o.eligible_processors.join(",")}`;
      const m = strata.get(key) ?? new Map<string, number>();
      m.set(o.processor_id, (m.get(o.processor_id) ?? 0) + 1);
      strata.set(key, m);
    }
    for (const [key, m] of strata) {
      const k = key.split("|")[2]!.split(",").length;
      const counts = [...m.values()];
      while (counts.length < k) counts.push(0);
      expect(Math.max(...counts) - Math.min(...counts), key).toBeLessThanOrEqual(1);
    }
  });

  it("labels every outcome, resolves unknowns by status lookup, and records only RailIQ-visible fields", () => {
    const labels = new Set(obs.map((o) => o.label));
    for (const l of labels)
      expect([
        "approved",
        "issuer_declined",
        "technical_failure",
        "capability_failure",
        "requires_action",
        "unresolved",
      ]).toContain(l);
    expect(obs.some((o) => o.resolved_by === "status_lookup")).toBe(true);
    for (const o of obs) expect(o.final).toBe(o.label !== "unresolved");
    const keys = Object.keys(obs[0]!);
    for (const hidden of ["target", "hidden", "base_rate", "true_probability", "customer_id"]) {
      expect(keys.some((k) => k.includes(hidden))).toBe(false);
    }
  });
});
