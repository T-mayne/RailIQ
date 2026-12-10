/**
 * Explain how RailIQ would evaluate one payment (M4). Read-only: no provider is called.
 *
 *   npm run score -- --credential cred_000123 --amount 10000 --currency GBP [--at ISO] [--book v1|b_increase]
 *
 * Prints eligibility (with exclusion reasons), each eligible candidate's approval estimate with
 * its evidence, fee breakdown and expected contribution, and the static-preference selection.
 */
import { parseArgs } from "node:util";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import type { CurrencyCode } from "../lib/money/currency.ts";
import { PRICING_BOOKS } from "../lib/pricing/agreements.ts";
import { evaluateRoutes, selectStaticPreference } from "../lib/routing/candidates.ts";
import type { CredentialRow } from "../lib/store/types.ts";
import { DEFAULT_MODEL_PATH, loadModelFile } from "../lib/estimation/model-file.ts";
import { localWorldPopulation } from "../simulator/runtime/local-world.ts";

const { values } = parseArgs({
  options: {
    credential: { type: "string" },
    amount: { type: "string" },
    currency: { type: "string" },
    at: { type: "string", default: "2026-11-05T10:00:00.000Z" },
    book: { type: "string", default: "v1" },
  },
});
if (!values.credential || !values.amount || !values.currency) {
  console.error(
    "usage: npm run score -- --credential cred_… --amount <minor units> --currency USD [--at ISO] [--book v1|b_increase]",
  );
  process.exit(2);
}
const book = PRICING_BOOKS[values.book as keyof typeof PRICING_BOOKS];
if (!book) throw new Error(`unknown pricing book ${values.book}`);
const amount = Number(values.amount);
if (!Number.isSafeInteger(amount) || amount <= 0)
  throw new Error("--amount must be a positive integer in minor units");

const c = localWorldPopulation().credentials.find((x) => x.credential_id === values.credential);
if (!c) throw new Error(`credential ${values.credential} not found in the local synthetic world`);
const credential: CredentialRow = {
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
};
const model = loadModelFile(DEFAULT_MODEL_PATH, NOVACOMMERCE_V1.no_history_approval_probability!);
const e = evaluateRoutes(
  {
    merchant_id: NOVACOMMERCE_V1.merchant_id,
    amount_minor: amount,
    currency: values.currency as CurrencyCode,
    at: values.at!,
    credential,
    allowed: [...NOVACOMMERCE_V1.processor_preference],
    margin_bps: NOVACOMMERCE_V1.contribution_margin_bps,
  },
  { registry: CAPABILITY_REGISTRY_V1, pricing: book, fx: SYNTHETIC_FX_V1, model },
);
const sel = selectStaticPreference(e, [...NOVACOMMERCE_V1.processor_preference]);
const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
console.log(
  `Payment: ${amount} ${values.currency} minor units · ${c.card_network} ${c.funding_type} · issuer ${c.issuer_id} (${c.issuer_country}) · token ${c.token_type} · at ${values.at}`,
);
console.log(
  `Versions: capabilities ${e.versions.registry} · pricing ${e.versions.pricing_book} · model ${e.versions.model} · fx ${e.versions.fx_snapshot}`,
);
if (model.training_observations === 0)
  console.log(
    "Model: no training data found (run `npm run bootstrap && npm run train`); using the no-history fallback.",
  );
for (const x of e.excluded) console.log(`  ✗ ${x.processor_id}: ${x.reason}`);
for (const k of e.candidates) {
  const ev = k.estimate;
  console.log(
    `  ✓ ${k.processor_id}: p=${pct(ev.probability)} [90% ${pct(ev.interval_90[0])}–${pct(ev.interval_90[1])}] from ${ev.successes}/${ev.trials} at ${ev.fallback_level}` +
      ` · fee ${k.fee.success_fee_minor} (${k.fee.success_components.map((f) => `${f.name} ${f.amount_minor}`).join(" + ")})` +
      (k.fee.failed_fee_minor ? ` · failed fee ${k.fee.failed_fee_minor}` : "") +
      ` · E[contribution] ${k.expected_contribution_minor} ${k.fee.currency} minor`,
  );
}
console.log(
  `Selected (static preference, M4): ${sel.selected?.processor_id ?? "none — no eligible route"}`,
);
const best = [...e.candidates].sort(
  (a, b) => b.expected_contribution_minor - a.expected_contribution_minor,
)[0];
if (best)
  console.log(`Highest expected contribution (informational; M5 strategy): ${best.processor_id}`);
