/**
 * M4 bootstrap history: 30,000 seeded October-2026 requests over the local world's customers
 * and credentials, each sent to ONE eligible processor chosen by stratified uniform allocation,
 * executed on the simulated providers, and logged as RailIQ routing observations.
 *
 *   npm run bootstrap               # -> data/generated/bootstrap/{observations.jsonl,metadata.json}
 *   npm run db:seed                 # loads these observations (and the trained model) into Postgres
 *
 * Only RailIQ-visible information is logged (pre-route metadata + observed outcome).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { VirtualClock } from "../lib/clock.ts";
import { evaluateEligibility } from "../lib/eligibility/engine.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import {
  REGION_OF,
  type ObservationLabel,
  type RoutingObservation,
} from "../lib/estimation/observations.ts";
import { resolveFromStatus } from "../lib/payments/attempt-recorder.ts";
import type { ProviderId } from "../lib/payments/types.ts";
import { PRICING_BOOK_V1, resolveAgreement } from "../lib/pricing/agreements.ts";
import { estimateFee } from "../lib/pricing/fees.ts";
import { rngFor } from "../lib/random/seeded.ts";
import type { AuthorizationResult } from "../lib/processors/contract.ts";
import { generatePopulation, sha256 } from "../simulator/generators/population.ts";
import { HiddenWorld } from "../simulator/hidden/world.ts";
import { SimulatedProcessor } from "../simulator/processor-behaviors/simulated-processor.ts";
import { LOCAL_WORLD, localWorldPopulation } from "../simulator/runtime/local-world.ts";
import { SCENARIOS } from "../simulator/scenarios/library.ts";

export const BOOTSTRAP = {
  label: "bootstrap_2026_10",
  start: "2026-10-01T00:00:00.000Z",
  days: 31,
  requests: 30_000,
  idPrefix: "pay_boot_",
  strategy: "bootstrap_stratified_uniform.v1",
} as const;

export function generateBootstrap() {
  const local = localWorldPopulation();
  const pop = generatePopulation({
    ...LOCAL_WORLD,
    requestCount: BOOTSTRAP.requests,
    customerCount: local.customers.length,
    stream: {
      label: BOOTSTRAP.label,
      start: BOOTSTRAP.start,
      days: BOOTSTRAP.days,
      idPrefix: BOOTSTRAP.idPrefix,
    },
  });
  if (JSON.stringify(pop.credentials) !== JSON.stringify(local.credentials)) {
    throw new Error("bootstrap stream must reuse the local world's credentials exactly");
  }
  const creds = new Map(local.credentials.map((c) => [c.credential_id, c]));

  const clock = new VirtualClock(BOOTSTRAP.start);
  const world = new HiddenWorld(SCENARIOS.normal, LOCAL_WORLD.fx, local.credentials);
  const processors: Record<ProviderId, SimulatedProcessor> = {
    psp_a: new SimulatedProcessor({ providerId: "psp_a", world, clock }),
    psp_b: new SimulatedProcessor({ providerId: "psp_b", world, clock }),
    psp_c: new SimulatedProcessor({ providerId: "psp_c", world, clock }),
  };

  const stratumCounter = new Map<string, number>();
  const observations: RoutingObservation[] = [];
  let noRoute = 0;
  return {
    pop,
    async run() {
      for (const p of pop.requests) {
        const c = creds.get(p.credential_id)!;
        const elig = evaluateEligibility(
          {
            merchant_id: p.merchant_id,
            amount_minor: p.amount_minor,
            currency: p.currency,
            channel: "ecommerce",
            capture_method: "manual",
            credential: c,
            allowed: ["psp_a", "psp_b", "psp_c"],
          },
          { registry: CAPABILITY_REGISTRY_V1, fx: LOCAL_WORLD.fx },
        );
        if (elig.eligible.length === 0) {
          noRoute++;
          continue;
        }
        // Stratified uniform allocation: permuted blocks within (country, network, eligible set).
        const set = elig.eligible.map((e) => e.processor_id);
        const stratum = `${c.issuer_country}|${c.card_network}|${set.join(",")}`;
        const i = stratumCounter.get(stratum) ?? 0;
        stratumCounter.set(stratum, i + 1);
        const block = Math.floor(i / set.length);
        const perm = [...set];
        const rng = rngFor(LOCAL_WORLD.seed, BOOTSTRAP.strategy, stratum, block);
        for (let j = perm.length - 1; j > 0; j--) {
          const k = rng.int(0, j);
          [perm[j], perm[k]] = [perm[k]!, perm[j]!];
        }
        const chosen = elig.eligible.find((e) => e.processor_id === perm[i % set.length])!;

        clock.advanceTo(p.created_at);
        const attempt_id = `att_${p.payment_id.slice(4)}`;
        const r: AuthorizationResult = await processors[chosen.processor_id].authorize({
          provider_operation_key: `${p.payment_id}:auth:1`,
          merchant_reference: p.payment_id,
          attempt_id,
          amount_minor: p.amount_minor,
          currency: p.currency,
          credential: {
            credential_id: c.credential_id,
            token_type: c.token_type,
            token_provider: c.token_provider,
            card_network: c.card_network,
            issuer_country: c.issuer_country,
            funding_type: c.funding_type,
          },
          capture_method: "manual",
        });
        const account = CAPABILITY_REGISTRY_V1.accounts.find(
          (a) => a.account_id === chosen.account_id,
        )!;
        const fee = estimateFee(
          p,
          account,
          resolveAgreement(PRICING_BOOK_V1, chosen.account_id, p.created_at)!,
          PRICING_BOOK_V1,
          LOCAL_WORLD.fx,
        );
        const label: ObservationLabel =
          r.outcome === "authorized"
            ? "approved"
            : r.outcome === "requires_action"
              ? "requires_action"
              : r.outcome === "unknown"
                ? "unresolved"
                : r.outcome === "rejected"
                  ? "capability_failure"
                  : r.failure_class === "issuer_decline"
                    ? "issuer_declined"
                    : r.failure_class === "technical"
                      ? "technical_failure"
                      : "capability_failure";
        observations.push({
          observation_id: `obs_${p.payment_id.slice(4)}`,
          payment_id: p.payment_id,
          attempt_id,
          created_at: p.created_at,
          processor_id: chosen.processor_id,
          account_id: chosen.account_id,
          issuer_id: c.issuer_id,
          issuer_country: c.issuer_country,
          region: REGION_OF[c.issuer_country],
          card_network: c.card_network,
          funding_type: c.funding_type,
          token_type: c.token_type,
          currency: p.currency,
          amount_minor: p.amount_minor,
          amount_usd_minor: elig.amount_usd_minor,
          attempt_context: "first_attempt",
          allocation_strategy: BOOTSTRAP.strategy,
          eligible_processors: set,
          allocation_probability: 1 / set.length,
          label,
          resolved_by: label === "unresolved" ? null : "response",
          final: label !== "unresolved",
          raw_code: "raw_code" in r ? r.raw_code : null,
          normalized_reason: "normalized_reason" in r ? r.normalized_reason : null,
          failure_class: r.outcome === "declined" ? r.failure_class : null,
          latency_ms: r.latency_ms,
          estimated_fee_minor: fee.success_fee_minor,
          fee_currency: fee.currency,
          pricing_version: fee.pricing_version,
          registry_version: elig.registry_version,
          policy_version: BOOTSTRAP.strategy,
        });
      }
      // Resolve unknown outcomes from authoritative status, after visibility lag has passed.
      clock.advance(3_600_000);
      for (const o of observations.filter((x) => x.label === "unresolved")) {
        const status = await processors[o.processor_id].getPaymentStatus(`${o.payment_id}:auth:1`);
        const resolved = resolveFromStatus(status);
        if (!resolved) continue;
        o.label =
          resolved === "authorized"
            ? "approved"
            : resolved === "requires_action"
              ? "requires_action"
              : "issuer_declined";
        if (resolved === "confirmed_failure" && status.lookup === "ok" && status.found) {
          o.raw_code = status.raw_code;
          // A failed (not declined) provider status is technical, not an issuer decision.
          if (status.status === "failed") o.label = "technical_failure";
        }
        o.resolved_by = "status_lookup";
        o.final = true;
      }
      return { observations, noRoute };
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const started = performance.now();
  const b = generateBootstrap();
  const { observations, noRoute } = await b.run();
  const jsonl = observations.map((o) => JSON.stringify(o)).join("\n") + "\n";
  const dir = "data/generated/bootstrap";
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/observations.jsonl`, jsonl);
  const count = <K extends keyof RoutingObservation>(k: K) => {
    const out: Record<string, number> = {};
    for (const o of observations) out[String(o[k])] = (out[String(o[k])] ?? 0) + 1;
    return out;
  };
  const allThree = observations.filter((o) => o.eligible_processors.length === 3);
  const share: Record<string, number> = {};
  for (const o of allThree) share[o.processor_id] = (share[o.processor_id] ?? 0) + 1;
  const meta = {
    generated_by: "scripts/bootstrap-observations.ts",
    ...BOOTSTRAP,
    seed: LOCAL_WORLD.seed,
    world_config_version: LOCAL_WORLD.world.config_version,
    registry_version: CAPABILITY_REGISTRY_V1.version,
    pricing_book: PRICING_BOOK_V1.book_version,
    requests: b.pop.requests.length,
    observations: observations.length,
    no_eligible_route: noRoute,
    labels: count("label"),
    resolved_by: count("resolved_by"),
    by_processor: count("processor_id"),
    all_three_eligible: {
      n: allThree.length,
      share: Object.fromEntries(
        Object.entries(share).map(([k, v]) => [
          k,
          Math.round((v / allThree.length) * 10_000) / 10_000,
        ]),
      ),
    },
    observations_sha256: sha256(jsonl),
    runtime_ms: Math.round(performance.now() - started),
  };
  writeFileSync(`${dir}/metadata.json`, JSON.stringify(meta, null, 2) + "\n");
  console.log(JSON.stringify(meta, null, 2));
}
