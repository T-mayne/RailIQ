# RailIQ — Simulation Specification

Source: [spec](spec/MASTER_SPEC.md) §05–07, §14, §16. Code: `simulator/`.

> Every parameter below is an **invented assumption for a fictional world**. None is a real
> market statistic or a real provider's performance. PSP A/B/C are fictional.

## 1. Merchant and world

| Item                           | Value                                           | Where                                                 |
| ------------------------------ | ----------------------------------------------- | ----------------------------------------------------- |
| Merchant                       | NovaCommerce (fictional), `merchant_nova`, US   | `lib/config/merchant.ts` (`novacommerce.merchant.v1`) |
| Reporting currency             | USD                                             | same                                                  |
| Contribution margin (pre-fees) | 30% (3000 bps), configurable                    | same                                                  |
| Processor preference           | PSP A primary, B secondary, C tertiary          | same                                                  |
| Requests / month               | 100,000                                         | `simulator/config/world.ts` (`novacommerce.world.v1`) |
| Scenario window                | 30 days from 2026-11-01T00:00Z (UTC)            | same                                                  |
| Customers                      | 40,000; 15% have a second credential            | same                                                  |
| Repeat behaviour               | 50% of purchases from the top-20% customer pool | same                                                  |
| Default seed                   | 42                                              | scripts                                               |

### Issuer-country mix

US 40%, UK 20%, Germany 15%, Brazil 10%, India 10%, Ghana 5%.

### Network / funding mix by country (assumed)

| Country | Visa / MC / Amex | Credit / Debit / Prepaid | Local-currency presentment |
| ------- | ---------------- | ------------------------ | -------------------------- |
| US      | 55 / 30 / 15     | 60 / 35 / 5              | USD 100%                   |
| GB      | 45 / 50 / 5      | 40 / 55 / 5              | GBP 80%, else USD          |
| DE      | 50 / 47 / 3      | 30 / 65 / 5              | EUR 85%                    |
| BR      | 40 / 58 / 2      | 65 / 30 / 5              | BRL 70%                    |
| IN      | 60 / 38 / 2      | 35 / 55 / 10             | INR 60%                    |
| GH      | 45 / 55 / 0      | 25 / 60 / 15             | GHS 50%                    |

Synthetic issuers: 4 per country (`iss_gb_a` … "Synthetic GB Issuer A").
Token types: network token 55%, vault token 35%, PSP-specific token 10% (bound to one
provider, **not portable**). 1% of credentials are visibly `expired`. Authentication
capability by country: US 70%, GB/DE 97%, BR 80%, IN 95%, GH 60%.

### Amounts

Bounded mixture: pick a bucket, then log-uniform within `[min, max)` (USD cents, non-overlapping):
$5–25 (17%), $25–50 (26%), $50–100 (30%), $100–250 (20%), $250–500 (5%), $500–1,500 (2%).
The $500+ bucket is capped at $1,500 (assumption). The USD reference amount is converted to
the presentment currency with the synthetic FX snapshot (HALF_UP, currency exponent); the
reporting value is the converted amount converted back to USD at the same snapshot.

**Measured (seed 42, 100,000 requests, `npm run generate`):** average $102.42, min $5.00,
max $1,499.68, total $10,242,145.16; bucket shares 17.00 / 26.12 / 29.89 / 19.98 / 4.98 / 2.03%;
country shares US 40.22, GB 20.17, DE 14.97, BR 9.78, IN 10.02, GH 4.85%; 33,326 distinct
customers transacted; CSV SHA-256 `e4a3019f…8387936c` (identical on repeat runs).

### Time

UTC hour-of-day intensity profile (overnight trough, evening peak), day-of-week profile, and
demand events: Black-Friday-like spike 2026-11-27 (×3), Cyber-Monday-like promo 2026-11-30
(×2), low-volume window 2026-11-10 02:00–06:00 (×0.3). Requests are apportioned to hours by
largest remainder (exact, deterministic), then placed uniformly within the hour with a seeded
draw. Measured: 9,799 requests on 2026-11-27 vs 3,264 on 2026-11-20.
Simplification: one global UTC profile rather than per-country local time (M2 backlog).

### Synthetic FX snapshot `fx_synthetic_2026_11_v1` (per 1 USD; not market rates)

GBP 0.79 · EUR 0.92 · BRL 5.80 · INR 84.00 · GHS 15.50 · (JPY 150 · KWD 0.307 for exponent tests).

## 2. Determinism

All draws use `rngFor(seed, ...labels)`; labels are stable identifiers (e.g.
`("route_outcome", payment_id, provider_id)`), never counters that depend on execution order.
Consequences: the same seed + config version reproduces the population byte-for-byte; the
potential outcome of payment X on provider Y is fixed regardless of routing strategy or the
order payments are processed (tested).

## 3. Processors (hidden behaviour, `simulator/hidden/behavior.ts`)

|                                   | PSP A           | PSP B               | PSP C               |
| --------------------------------- | --------------- | ------------------- | ------------------- |
| Base approval (unlisted segments) | 94%             | 93%                 | 92%                 |
| Technical error rate              | 0.2%            | 0.3%                | 0.4%                |
| Median latency (log-normal σ=0.3) | 240 ms          | 310 ms              | 190 ms              |
| Latency outliers                  | 0.5% × U(4,15)  | same                | same                |
| Timeout (RailIQ side)             | 3,000 ms        | 3,000 ms            | 3,000 ms            |
| Lost response after processing    | 0.05%           | 0.05%               | 0.05%               |
| Lost request before provider      | 0.02%           | 0.02%               | 0.02%               |
| Supported currencies (global)     | USD GBP EUR BRL | USD GBP EUR BRL INR | USD GBP EUR         |
| Supported networks                | Visa MC Amex    | Visa MC Amex        | Visa MC             |
| Intended strength                 | US              | Europe              | lower-cost domestic |

Pricing (2.9% / 2.5% / 2.2% + $0.30) is router-visible configuration, introduced in M4
(`lib/pricing`), and is not part of hidden behaviour.

Hidden segment matrix — P(approve | submitted, no technical failure), A / B / C:
US Visa 97/94/95 · UK MC 93/97/91 · DE Visa 92/96/93 · BR MC 90/95/91 · IN Visa 89/94/88 ·
GH MC 91/90/94. Other segments use the base rate.

## 4. Conditional approval model (no double counting)

For a payment with credential c and provider i:

```
target_i = clamp( segment_or_base_i
                  + amount_adj(USD value)      // ≥$250: −1pp, ≥$500: −3pp
                  + funding_adj               // prepaid −4pp, debit +0.2pp
                  + issuer_effect(issuer, i)  // seeded, uniform in ±2pp
                , 0.01, 0.995)

q        = 0.6 × (1 − max_i target_i)          // shared issuer-condition probability
p_i      = target_i / (1 − q)                  // route-specific approval, given no shared condition
P(approve on i) = (1 − q) · p_i = target_i     // matches the target exactly
```

Draw order inside a provider (first match wins):

1. **Capability** — unsupported currency/network, credential not compatible, or a PSP token from
   another provider → confirmed failure `route_not_supported` (class `capability`).
2. **Outage** (scenario) → `processor_unavailable` (class `technical`).
3. **Technical error** — `rngFor(seed,"technical",payment,provider)` < rate × multiplier →
   `confirmed_technical_failure`. No authorization exists at the provider.
4. **Expired credential** → `expired_card`.
5. **Authentication** — issuer-level draw `rngFor(seed,"sca_required",payment)` with rate by
   issuer country (US 1, GB 8, DE 10, BR 2, IN 6, GH 1 %) for capable credentials →
   `requires_action`. Customer completion succeeds 90% (or as injected).
6. **Shared latent condition** — persistent per credential: card blocked (0.3%) →
   `issuer_retry_prohibited`; per payment: with probability q, one of insufficient funds 45%,
   suspected fraud 15%, do-not-try-again 15%, invalid account 10%, do-not-honor 15%. **Keyed by
   payment only, so every provider sees the same condition** — a retry elsewhere cannot fix it.
7. **Route-specific decision** — `rngFor(seed,"route_outcome",payment,provider)` < p_i, else
   `05_do_not_honor` → `unclassified_decline`.

Raw provider codes (e.g. `51_insufficient_funds`) and normalized reasons are stored separately.

## 5. Uncertainty and delivery

The provider **first persists its true outcome**, then delivers the response:

| Case                              | Provider state   | RailIQ receives                    | Status lookup                                   |
| --------------------------------- | ---------------- | ---------------------------------- | ----------------------------------------------- |
| Normal                            | outcome recorded | the outcome                        | definitive                                      |
| Latency > timeout                 | outcome recorded | `unknown` (timeout) after 3,000 ms | `not_found` until `visible_at`, then definitive |
| Lost response (rate or injection) | outcome recorded | `unknown`                          | definitive                                      |
| Lost request (rate or injection)  | **nothing**      | `unknown`                          | `not_found` (non-definitive)                    |
| Status API unavailable (scenario) | unchanged        | —                                  | `unavailable` (non-definitive)                  |
| Visibility lag (scenario)         | recorded         | —                                  | `not_found` until lag passes                    |

`not_found` and `unavailable` are **never** treated as proof of failure.

Idempotency: replaying the same `provider_operation_key` with the same payload returns the
stored true result without a second authorization; a different payload →
`rejected/idempotency_conflict`. Lost-request and lost-response draws are keyed by delivery
number, so a replay can succeed where the first delivery was lost.

## 6. Scenarios and injections (`simulator/scenarios/scenario.ts`)

A `Scenario` (id, version, seed) may set per-provider conditions — `outage`,
`technical_error_multiplier`, `latency_multiplier`, `lost_response_rate`,
`status_lookup_available`, `status_visibility_lag_ms` — and per-payment **injections**
(first delivery only): `technical_failure`, `provider_outage`, `shared_issuer_decline(reason)`,
`authentication_required`, `approved_then_response_lost`, `request_lost`, `approve`.
Injections alter the hidden world only; RailIQ code paths are identical to natural events.
They back the Simulator screen's scenario picker.

Planned (M2+): partial regional/account degradation, capacity constraints, drift (B degrades
or A improves for UK Mastercard at a hidden time), fee changes, correlated outages, delayed /
duplicated / reordered signed event delivery.

## 7. Isolation

Each `HiddenWorld` + `SimulatedProcessor` set is a fresh object graph per scenario/run;
nothing is global. Experiment runs (M8) carry `run_id` and cannot contaminate main merchant data.

## 8. Known simplifications (M1)

- Single global UTC diurnal profile; no per-country local time.
- Amount and FX are independent of customer history.
- Capture/void/refund responses are never lost in M1 (latency only).
- Events are written to an in-memory outbox but not yet delivered (M2).
- Only PSP A is instantiated in the demo; B/C behaviour data exists for the shared-condition
  model but their adapters arrive in M2.
