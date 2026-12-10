import { createHash } from "node:crypto";
import type { MerchantConfig } from "../../lib/config/merchant.ts";
import { isCurrencyCode, type CurrencyCode } from "../../lib/money/currency.ts";
import { convertMinor, type FxSnapshot } from "../../lib/money/fx.ts";
import { rngFor, type Rng } from "../../lib/random/seeded.ts";
import {
  PaymentRequest,
  SyntheticCredential,
  SyntheticCustomer,
  type CountryCode,
  type ProviderId,
} from "../../lib/payments/types.ts";
import { configHash, type WorldConfig } from "../config/world.ts";

/**
 * Seeded synthetic population generator (Section 05).
 *
 * Determinism: every entity is generated from rngFor(seed, config_version, kind, index).
 * Arrival times are apportioned deterministically across hours from the intensity profile,
 * so the same (seed, config version) always yields byte-identical output.
 */

export const GENERATOR_VERSION = "population-generator.v2";

export interface Population {
  seed: number;
  world_config_version: string;
  merchant_config_version: string;
  fx_snapshot_id: string;
  customers: SyntheticCustomer[];
  credentials: SyntheticCredential[];
  requests: PaymentRequest[];
}

export interface GenerateOptions {
  seed: number;
  world: WorldConfig;
  merchant: MerchantConfig;
  fx: FxSnapshot;
  /** Override request_count (e.g. smaller tests). Defaults to world.request_count. */
  requestCount?: number;
  /** Override customer_count. Defaults to world.customer_count scaled with requestCount. */
  customerCount?: number;
  /**
   * Generate requests for a different time window over the SAME customers and credentials
   * (e.g. the October bootstrap history, M4). Customers are unaffected; arrival and payment
   * randomness use `label` so the stream is independent of the main one. Absent = unchanged.
   */
  stream?: { label: string; start: string; days: number; idPrefix: string };
}

const PROVIDERS: ProviderId[] = ["psp_a", "psp_b", "psp_c"];
const pad = (n: number, width = 6) => String(n).padStart(width, "0");
const HOUR_MS = 3_600_000;

function issuerFor(rng: Rng, country: CountryCode, perCountry: number) {
  const idx = rng.int(0, perCountry - 1);
  const letter = String.fromCharCode(65 + idx);
  return {
    issuer_id: `iss_${country.toLowerCase()}_${letter.toLowerCase()}`,
    issuer_name: `Synthetic ${country} Issuer ${letter}`,
  };
}

/** Largest-remainder apportionment of `total` across weights (deterministic, exact sum). */
function apportion(weights: number[], total: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (w / sum) * total);
  const floors = raw.map(Math.floor);
  let remaining = total - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remaining <= 0) break;
    floors[i]! += 1;
    remaining -= 1;
  }
  return floors;
}

/**
 * Relative traffic intensity per scenario hour. `offsetHours` evaluates the hour-of-day and
 * day-of-week profiles in a local time zone (issuer_local mode); 0 means UTC.
 * Demand events are global UTC windows in both modes.
 */
export function hourlyIntensity(world: WorldConfig, offsetHours = 0): number[] {
  const start = new Date(world.scenario_start).getTime();
  const hours = world.scenario_days * 24;
  const events = world.demand_events.map((e) => ({
    start: new Date(e.start).getTime(),
    end: new Date(e.end).getTime(),
    multiplier: e.multiplier,
  }));
  return Array.from({ length: hours }, (_, h) => {
    const t = start + h * HOUR_MS;
    const d = new Date(t + offsetHours * HOUR_MS);
    let w = world.hourly_intensity[d.getUTCHours()]! * world.weekday_intensity[d.getUTCDay()]!;
    for (const e of events) if (t >= e.start && t < e.end) w *= e.multiplier;
    return w;
  });
}

export function generatePopulation(opts: GenerateOptions): Population {
  const { seed, world, merchant, fx } = opts;
  const v = world.config_version;
  const requestCount = opts.requestCount ?? world.request_count;
  const customerCount =
    opts.customerCount ??
    Math.max(1, Math.round((world.customer_count * requestCount) / world.request_count));

  // --- Customers and credentials -------------------------------------------------------
  const customers: SyntheticCustomer[] = [];
  const credentials: SyntheticCredential[] = [];
  const credsByCustomer: SyntheticCredential[][] = [];
  const scenarioStartMs = new Date(world.scenario_start).getTime();
  const stream = opts.stream;
  // Arrival window and randomness labels: the main window, or the requested stream's.
  const arrivalWorld = stream
    ? { ...world, scenario_start: stream.start, scenario_days: stream.days }
    : world;
  const arrivalStartMs = new Date(arrivalWorld.scenario_start).getTime();
  const sl: string[] = stream ? ["stream", stream.label] : [];
  const idPrefix = stream?.idPrefix ?? "pay_";
  let credCounter = 0;

  for (let i = 0; i < customerCount; i++) {
    const rng = rngFor(seed, v, "customer", i);
    const home = rng.weighted(world.issuer_country_weights) as CountryCode;
    const customer = {
      customer_id: `cus_${pad(i + 1)}`,
      merchant_id: merchant.merchant_id,
      home_country: home,
      created_at: new Date(scenarioStartMs - rng.int(1, 730) * 86_400_000).toISOString(),
    };
    customers.push(customer);

    const nCreds = rng.chance(world.second_credential_rate) ? 2 : 1;
    const owned: SyntheticCredential[] = [];
    for (let c = 0; c < nCreds; c++) {
      credCounter += 1;
      const crng = rngFor(seed, v, "credential", customer.customer_id, c);
      const issuer = issuerFor(crng, home, world.issuers_per_country);
      const network = crng.weighted(world.network_weights_by_country[home]!);
      const funding = crng.weighted(world.funding_weights_by_country[home]!);
      const tokenType = crng.weighted(world.token_type_weights);
      const tokenProvider = tokenType === "psp_token" ? PROVIDERS[crng.int(0, 2)]! : null;
      owned.push({
        credential_id: `cred_${pad(credCounter)}`,
        customer_id: customer.customer_id,
        ...issuer,
        issuer_country: home,
        card_network: network,
        funding_type: funding,
        token_type: tokenType,
        token_provider: tokenProvider,
        status: crng.chance(world.expired_credential_rate) ? "expired" : "active",
        // A PSP-specific token is NOT portable; network/vault tokens are (synthetically).
        compatible_providers: tokenProvider ? [tokenProvider] : [...PROVIDERS],
        supports_authentication: crng.chance(world.authentication_capable_rate_by_country[home]!),
      });
    }
    credentials.push(...owned);
    credsByCustomer.push(owned);
  }

  // --- Arrival times (deterministic apportionment, then seeded within-hour offsets) -----
  // utc_global (v1): one global UTC profile; the customer (and so the country) is drawn later.
  // issuer_local (v2): requests are apportioned to countries exactly, then to hours using each
  // country's local-time profile, and the customer is drawn from that country's pool.
  const arrivals: Array<{ ts: number; country: CountryCode | null }> = [];
  if ((world.diurnal_mode ?? "utc_global") === "issuer_local") {
    const countries = Object.keys(world.issuer_country_weights).sort() as CountryCode[];
    const perCountry = apportion(
      countries.map((c) => world.issuer_country_weights[c]!),
      requestCount,
    );
    countries.forEach((country, ci) => {
      const offset = world.utc_offset_hours?.[country] ?? 0;
      const counts = apportion(hourlyIntensity(arrivalWorld, offset), perCountry[ci]!);
      counts.forEach((count, h) => {
        const rng = rngFor(seed, v, ...sl, "arrivals", country, h);
        for (let k = 0; k < count; k++) {
          arrivals.push({ ts: arrivalStartMs + h * HOUR_MS + rng.int(0, HOUR_MS - 1), country });
        }
      });
    });
    arrivals.sort((a, b) => a.ts - b.ts || a.country!.localeCompare(b.country!));
  } else {
    const counts = apportion(hourlyIntensity(arrivalWorld), requestCount);
    counts.forEach((count, h) => {
      const rng = rngFor(seed, v, ...sl, "arrivals", h);
      for (let k = 0; k < count; k++) {
        arrivals.push({
          ts: arrivalStartMs + h * HOUR_MS + rng.int(0, HOUR_MS - 1),
          country: null,
        });
      }
    });
    arrivals.sort((a, b) => a.ts - b.ts);
  }

  // Per-country customer pools (issuer_local mode). The first 20% of each pool is the
  // "repeat" segment, mirroring the global pool used by utc_global mode.
  const poolByCountry = new Map<CountryCode, number[]>();
  customers.forEach((c, idx) => {
    const list = poolByCountry.get(c.home_country) ?? [];
    list.push(idx);
    poolByCountry.set(c.home_country, list);
  });

  // --- Payment requests ---------------------------------------------------------------
  const repeatPoolSize = Math.max(1, Math.floor(customerCount * 0.2));
  const bucketWeights = Object.fromEntries(
    world.amount_buckets.map((b, i) => [String(i), b.weight]),
  ) as Record<string, number>;

  const requests: PaymentRequest[] = arrivals.map(({ ts, country: arrivalCountry }, i) => {
    const paymentId = `${idPrefix}${pad(i + 1)}`;
    const rng = rngFor(seed, v, ...sl, "payment", paymentId);

    let customerIdx: number;
    const pool = arrivalCountry ? poolByCountry.get(arrivalCountry) : undefined;
    if (pool && pool.length > 0) {
      const repeatSize = Math.max(1, Math.floor(pool.length * 0.2));
      const fromRepeat = pool.length > 1 && rng.chance(world.repeat_customer_share);
      customerIdx = fromRepeat
        ? pool[rng.int(0, repeatSize - 1)]!
        : pool[rng.int(Math.min(repeatSize, pool.length - 1), pool.length - 1)]!;
    } else {
      const fromRepeatPool = customerCount > 1 && rng.chance(world.repeat_customer_share);
      customerIdx = fromRepeatPool
        ? rng.int(0, repeatPoolSize - 1)
        : rng.int(Math.min(repeatPoolSize, customerCount - 1), customerCount - 1);
    }
    const owned = credsByCustomer[customerIdx]!;
    const credential = owned.length > 1 && rng.chance(0.3) ? owned[1]! : owned[0]!;

    // Bounded mixture: pick bucket, then log-uniform within [min, max).
    const bucket = world.amount_buckets[Number(rng.weighted(bucketWeights))]!;
    const u = rng.next();
    const usd = Math.min(
      bucket.max_minor - 1,
      Math.floor(
        Math.exp(
          Math.log(bucket.min_minor) +
            u * (Math.log(bucket.max_minor) - Math.log(bucket.min_minor)),
        ),
      ),
    );

    const country = credential.issuer_country;
    const local = world.local_currency[country]!;
    if (!isCurrencyCode(local)) throw new Error(`Unknown local currency ${local}`);
    const currency: CurrencyCode = rng.chance(world.local_currency_presentment[country]!)
      ? local
      : "USD";
    const amountMinor = convertMinor(usd, "USD", currency, fx);

    return {
      payment_id: paymentId,
      merchant_id: merchant.merchant_id,
      customer_id: credential.customer_id,
      credential_id: credential.credential_id,
      amount_minor: amountMinor,
      currency,
      merchant_country: merchant.merchant_country,
      issuer_country: country,
      card_network: credential.card_network,
      funding_type: credential.funding_type,
      transaction_type: "customer_initiated",
      channel: "ecommerce",
      created_at: new Date(ts).toISOString(),
      amount_reporting_minor: convertMinor(amountMinor, currency, "USD", fx),
      reporting_currency: "USD",
      fx_snapshot_id: fx.id,
    };
  });

  return {
    seed,
    world_config_version: v,
    merchant_config_version: merchant.config_version,
    fx_snapshot_id: fx.id,
    customers,
    credentials,
    requests,
  };
}

// --- Export, statistics and validation ------------------------------------------------

export const CSV_COLUMNS = [
  "payment_id",
  "merchant_id",
  "customer_id",
  "credential_id",
  "amount_minor",
  "currency",
  "merchant_country",
  "issuer_country",
  "card_network",
  "funding_type",
  "transaction_type",
  "channel",
  "created_at",
  "amount_reporting_minor",
  "reporting_currency",
  "fx_snapshot_id",
] as const satisfies ReadonlyArray<keyof PaymentRequest>;

function csvCell(value: unknown): string {
  const s = String(value ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<T extends object>(rows: T[], columns: ReadonlyArray<keyof T>): string {
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvCell(row[c])).join(","));
  return lines.join("\n") + "\n";
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function shares<T extends string>(values: T[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of values) counts[v] = (counts[v] ?? 0) + 1;
  const out: Record<string, number> = {};
  for (const k of Object.keys(counts).sort()) out[k] = round4(counts[k]! / values.length);
  return out;
}

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

export interface PopulationStats {
  request_count: number;
  customer_count: number;
  credential_count: number;
  distinct_customers_transacting: number;
  avg_amount_reporting_minor: number;
  min_amount_reporting_minor: number;
  max_amount_reporting_minor: number;
  total_amount_reporting_minor: number;
  issuer_country_share: Record<string, number>;
  card_network_share: Record<string, number>;
  funding_type_share: Record<string, number>;
  currency_share: Record<string, number>;
  token_type_share_of_credentials: Record<string, number>;
  amount_bucket_share: Record<string, number>;
  requests_per_day: Record<string, number>;
  first_created_at: string;
  last_created_at: string;
}

export function computeStats(pop: Population, world: WorldConfig): PopulationStats {
  const r = pop.requests;
  const amounts = r.map((x) => x.amount_reporting_minor);
  const total = amounts.reduce((a, b) => a + b, 0);
  const bucketOf = (usd: number) => {
    // Reporting value is a round trip through FX, so allow a 1-cent tolerance at bounds.
    const b = world.amount_buckets.find((x) => usd >= x.min_minor - 1 && usd < x.max_minor + 1);
    return b ? b.label : "out_of_range";
  };
  const perDay: Record<string, number> = {};
  for (const x of r) {
    const d = x.created_at.slice(0, 10);
    perDay[d] = (perDay[d] ?? 0) + 1;
  }
  return {
    request_count: r.length,
    customer_count: pop.customers.length,
    credential_count: pop.credentials.length,
    distinct_customers_transacting: new Set(r.map((x) => x.customer_id)).size,
    avg_amount_reporting_minor: Math.round(total / Math.max(1, r.length)),
    min_amount_reporting_minor: Math.min(...amounts),
    max_amount_reporting_minor: Math.max(...amounts),
    total_amount_reporting_minor: total,
    issuer_country_share: shares(r.map((x) => x.issuer_country)),
    card_network_share: shares(r.map((x) => x.card_network)),
    funding_type_share: shares(r.map((x) => x.funding_type)),
    currency_share: shares(r.map((x) => x.currency)),
    token_type_share_of_credentials: shares(pop.credentials.map((c) => c.token_type)),
    amount_bucket_share: shares(amounts.map(bucketOf)),
    requests_per_day: perDay,
    first_created_at: r[0]?.created_at ?? "",
    last_created_at: r[r.length - 1]?.created_at ?? "",
  };
}

export function datasetMetadata(pop: Population, world: WorldConfig, csv: string) {
  return {
    generator_version: GENERATOR_VERSION,
    environment: "simulation",
    synthetic: true,
    disclaimer:
      "Synthetic data generated for a non-production simulation. Not real cardholders, transactions or market statistics.",
    seed: pop.seed,
    world_config_version: pop.world_config_version,
    world_config_hash: configHash(world),
    merchant_config_version: pop.merchant_config_version,
    fx_snapshot_id: pop.fx_snapshot_id,
    csv_sha256: sha256(csv),
    stats: computeStats(pop, world),
  };
}

/** A PAN-shaped number: 13–19 consecutive digits. Synthetic data must never contain one. */
export const PAN_LIKE = /(?<!\d)\d{13,19}(?!\d)/;

export interface ValidationReport {
  ok: boolean;
  errors: string[];
}

export function validatePopulation(pop: Population, world: WorldConfig): ValidationReport {
  const errors: string[] = [];
  const customerIds = new Set<string>();
  for (const c of pop.customers) {
    const parsed = SyntheticCustomer.safeParse(c);
    if (!parsed.success) errors.push(`customer ${c.customer_id}: ${parsed.error.message}`);
    if (customerIds.has(c.customer_id)) errors.push(`duplicate customer ${c.customer_id}`);
    customerIds.add(c.customer_id);
  }
  const creds = new Map<string, SyntheticCredential>();
  for (const c of pop.credentials) {
    const parsed = SyntheticCredential.safeParse(c);
    if (!parsed.success) errors.push(`credential ${c.credential_id}: ${parsed.error.message}`);
    if (creds.has(c.credential_id)) errors.push(`duplicate credential ${c.credential_id}`);
    if (!customerIds.has(c.customer_id)) errors.push(`credential ${c.credential_id}: orphan`);
    if (c.token_type === "psp_token" && c.compatible_providers.length !== 1)
      errors.push(`credential ${c.credential_id}: psp_token must be single-provider`);
    creds.set(c.credential_id, c);
  }
  const start = new Date(world.scenario_start).getTime();
  const end = start + world.scenario_days * 86_400_000;
  const minUsd = Math.min(...world.amount_buckets.map((b) => b.min_minor));
  const maxUsd = Math.max(...world.amount_buckets.map((b) => b.max_minor));
  const paymentIds = new Set<string>();
  let prev = -Infinity;
  for (const r of pop.requests) {
    const parsed = PaymentRequest.safeParse(r);
    if (!parsed.success) errors.push(`payment ${r.payment_id}: ${parsed.error.message}`);
    if (paymentIds.has(r.payment_id)) errors.push(`duplicate payment ${r.payment_id}`);
    paymentIds.add(r.payment_id);
    const cred = creds.get(r.credential_id);
    if (!cred) errors.push(`payment ${r.payment_id}: unknown credential`);
    else {
      if (cred.customer_id !== r.customer_id)
        errors.push(`payment ${r.payment_id}: credential not owned by customer`);
      if (cred.card_network !== r.card_network || cred.issuer_country !== r.issuer_country)
        errors.push(`payment ${r.payment_id}: metadata mismatch with credential`);
    }
    const t = new Date(r.created_at).getTime();
    if (t < start || t >= end) errors.push(`payment ${r.payment_id}: outside scenario window`);
    if (t < prev) errors.push(`payment ${r.payment_id}: not time-ordered`);
    prev = t;
    // 1-cent tolerance for FX round trip.
    if (r.amount_reporting_minor < minUsd - 1 || r.amount_reporting_minor > maxUsd)
      errors.push(`payment ${r.payment_id}: amount out of configured bounds`);
  }
  const serialized = JSON.stringify(pop);
  if (PAN_LIKE.test(serialized)) errors.push("population contains a PAN-like digit sequence");
  return { ok: errors.length === 0, errors: errors.slice(0, 50) };
}
