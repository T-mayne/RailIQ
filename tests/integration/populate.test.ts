import { describe, expect, it } from "vitest";
import { summarize } from "../../lib/analytics/compute.ts";
import { generateTestApiKey } from "../../lib/api/keys.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import { emptyModel } from "../../lib/estimation/hierarchical.ts";
import { emptyLatencyModel } from "../../lib/estimation/latency.ts";
import { MemoryPaymentStore } from "../../lib/store/memory.ts";
import type { Scope } from "../../lib/store/types.ts";
import { localWorldPopulation } from "../../simulator/runtime/local-world.ts";
import { populate, runIdFor } from "../../scripts/populate-core.ts";
import { policyRow } from "../fixtures/api.ts";

/**
 * `npm run populate` drives traffic through the real service. Same arguments must give the
 * same records (reproducible), tagged with the run, with invariants intact.
 */
const SCOPE: Scope = { merchant_id: NOVACOMMERCE_V1.merchant_id, environment: "simulation" };

async function freshStore() {
  const store = new MemoryPaymentStore();
  const key = generateTestApiKey();
  store.addApiKey(key.hash, { ...SCOPE, key_id: "key_pop", prefix: key.prefix });
  for (const c of localWorldPopulation().credentials) {
    store.addCredential(SCOPE, {
      credential_id: c.credential_id,
      customer_id: c.customer_id,
      issuer_id: c.issuer_id,
      issuer_country: c.issuer_country,
      card_network: c.card_network,
      funding_type: c.funding_type,
      token_type: c.token_type,
      token_provider: c.token_provider,
      status: c.status,
      compatible_providers: c.compatible_providers,
      supports_authentication: c.supports_authentication,
    });
  }
  await store.insertPolicy(
    policyRow(
      SCOPE,
      1,
      {
        strategy: "expected_contribution",
        margin_bps: 3000,
        allowed_processors: ["psp_a", "psp_b", "psp_c"],
        processor_rules: [],
        retry_budget: 1,
        notes: null,
      },
      "active",
    ),
  );
  return { store, key: key.key };
}

const OPTS = {
  scenario: "psp_a_outage" as const,
  seed: 7,
  payments: 400,
  start: "2026-11-12T13:00:00.000Z",
  days: 1,
  capture_share: 0.9,
  authentication_completion: 0.8,
};

describe("populate (memory store)", () => {
  it(
    "is reproducible, tags every payment with its run, and keeps invariants",
    { timeout: 120_000 },
    async () => {
      const results = [];
      for (let i = 0; i < 2; i++) {
        const { store, key } = await freshStore();
        const out = await populate({
          ...OPTS,
          store,
          scope: SCOPE,
          apiKey: key,
          model: emptyModel(0.85),
          latency: emptyLatencyModel(),
        });
        const facts = await store.listPaymentFacts(SCOPE, {});
        const run = await store.getRun(SCOPE, out.run_id);
        results.push({ out, facts, run, dup: await store.countActualDuplicates(SCOPE) });
      }
      const [a, b] = results;
      expect(a!.out.run_id).toBe(runIdFor(OPTS));
      expect(a!.facts).toHaveLength(400);
      expect(a!.facts.every((f) => f.run_id === a!.out.run_id)).toBe(true);
      expect(a!.run?.completed_at).not.toBeNull();
      expect(a!.run?.manifest).toMatchObject({ generator: "populate.v1", payments: 400 });
      const ctx = { fx: SYNTHETIC_FX_V1, reporting_currency: "USD" as const, margin_bps: 3000 };
      expect(JSON.stringify(summarize(a!.facts, ctx))).toBe(
        JSON.stringify(summarize(b!.facts, ctx)),
      );
      expect(a!.facts.map((f) => [f.payment_id, f.status])).toEqual(
        b!.facts.map((f) => [f.payment_id, f.status]),
      );
      expect(a!.dup).toEqual({ payments_multi_authorized: 0, orders_multi_payment: 0 });
      const s = summarize(a!.facts, ctx);
      expect(s.captured_volume).toBeGreaterThan(0);
    },
  );

  it("refuses to run the same arguments twice into one store", async () => {
    const { store, key } = await freshStore();
    const base = {
      ...OPTS,
      payments: 20,
      store,
      scope: SCOPE,
      apiKey: key,
      model: emptyModel(0.85),
      latency: emptyLatencyModel(),
    };
    await populate(base);
    await expect(populate(base)).rejects.toThrow(/already exists/);
  });
});
