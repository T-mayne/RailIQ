# RailIQ — Build Roadmap and Milestone Gates

Source: [spec](spec/MASTER_SPEC.md) §25, §29. The five-week plan (75–120 h) is a planning
estimate, not a guarantee. Each milestone stops at its gate for product-owner review. If the
schedule slips, publish scoped V1 and keep remaining milestones explicit — never cut financial safety.

| #   | Milestone                                                                                                                                                                                                                 | Spec days   | Release | Gate (acceptance)                                                                                                                                                                           | Status                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| M1  | Foundations + first vertical slice: docs, setup, synthetic world, generator, adapter contract, PSP A, recorder, CLI demo                                                                                                  | 1–5, part 7 | V1      | Synthetic payment generated reproducibly, submitted to an independent simulated processor, outcome observed and recorded accurately incl. timeout after authorization; all slice tests pass | Done (committed 105edb7)    |
| M2  | PSP B & C through the shared contract suite; signed provider event outbox with duplication/reordering; scenario library (outage, partial degradation, latency, drift, fee change, correlated outage); simulator QA report | 6–7         | V1      | Week-1 gate: three independent providers reproduce seeded outcomes incl. lost response; router has no access to hidden model                                                                | Done                        |
| M3  | Next.js app skeleton + local Postgres (Supabase CLI) migrations; canonical payment state machine; `/api/v1/payments` create/get/attempts/capture/cancel; merchant-API idempotency; test API keys; correlation IDs         | 8–9         | V1      | API creates, authorizes, retrieves, captures and traces a synthetic payment; rejects invalid input/transitions; unresolved status returned correctly                                        | Done (committed 647aee1)    |
| M4  | Capability registry + exclusions; pricing/FX engine (versioned); bootstrap observations; hierarchical smoothed estimator                                                                                                  | 10–12       | V1      | UK MC scored per eligible provider without executing all; sparse fallback deterministic; no-route and ineligible cases tested                                                               | **Done — awaiting review**  |
| M5  | Five strategies + latency demo objective; decision logs; policies (versions); retry policy; three-layer idempotency; concurrency and crash recovery; unresolved queue                                                     | 13–14       | V1      | Week-2 gate: payment routes intelligently, records evidence, survives safe failure cases; no alternate auth after lost response                                                             | Next                        |
| M6  | Health metrics + circuit breakers; webhook/event ingestion, dedupe, stale-event protection, replay/dead-letter                                                                                                            | 15–16       | V1      | Breaker opens only on appropriate signals; recovery; idempotent replay; all-route failure returns non-executed status                                                                       | Planned                     |
| M7  | Central metric definitions + analytics; overview; transaction explorer + traces; policy, processor, simulator screens; Playwright                                                                                         | 17–20       | V1      | Every screen on the same API; drill-downs reconcile; no hardcoded KPIs                                                                                                                      | Planned                     |
| M8  | Experiment lab + CLI runner + reference runs with manifests; security/QA; release docs; tag v1                                                                                                                            | 21          | V1      | Week-3 gate: publishable V1 with actual reproducible results, if tests pass                                                                                                                 | Planned                     |
| M9  | Point-in-time ML data; logistic regression (scikit-learn); calibration/evaluation; TS inference + parity tests; model governance                                                                                          | 22–25       | V2      | No leakage; calibrated; parity tested; results reported even without uplift                                                                                                                 | Planned                     |
| M10 | Controlled exploration (epsilon-greedy); drift scenarios; economic comparison + model report                                                                                                                              | 26–28       | V2      | Week-4 gate: adaptation evaluated vs baselines incl. negative cases                                                                                                                         | Planned                     |
| M11 | Stripe sandbox adapter (PaymentIntents, test keys only, owner-authorized); lifecycle/webhook tests                                                                                                                        | 29–30       | V2      | Contract suite passes against sandbox; live mode rejected                                                                                                                                   | Planned (needs owner setup) |
| M12 | Fee/settlement reconciliation; exceptions lifecycle                                                                                                                                                                       | 31          | V2      | Exceptions generated and matched from independent data                                                                                                                                      | Planned                     |
| M13 | Typed analytics tools; Copilot UI + evaluation fixtures; no-key guided mode                                                                                                                                               | 32–33       | V2      | Cites tool outputs, no invented metrics, no mutations, fails safely                                                                                                                         | Planned                     |
| M14 | Final security, deployment (Vercel/Supabase, owner-approved), browser QA; case study, video, recruiter package; tag v2                                                                                                    | 34–35       | V2      | Week-5 gate: release only verified capabilities                                                                                                                                             | Planned                     |
| V3  | Contextual bandit; advanced policy experiments; multi-merchant admin; APMs (bank transfer, mobile money, stablecoins); risk/chargeback economics; interchange-plus and contracts; scaling research                        | —           | V3      | Prerequisites + tests specified before work starts                                                                                                                                          | Backlog                     |

## Commit sequence (spec §27)

init → synthetic generator → simulated adapters → lifecycle → eligibility → pricing →
economic routing → retry → timeout and duplicate tests → health and events → analytics →
experiments → ML model → adaptive routing → sandbox → reconciliation → Copilot → docs and
measured results. Commit only working, reviewed increments; tag v1/v2.

## M2 outcome

Delivered: PSP B and C through the shared contract suite; time-windowed, segment-scoped
scenarios + library; signed at-least-once webhook delivery; world v2 with issuer-local time;
simulator QA report ([reports/SIMULATOR_QA_M2.md](reports/SIMULATOR_QA_M2.md)), which found and
fixed a model bug (ADR-011). Deferred: fee-change scenarios → M4 (ADR-014). Details:
[reports/M2_COMPLETION_REPORT.md](reports/M2_COMPLETION_REPORT.md).

## M3 outcome

Delivered and verified on both stores (memory + local Supabase Postgres): canonical state
machine, merchant API v1 (create/get/attempts/capture/cancel), idempotency, test API keys,
static route, migrations with DB-enforced invariants, Next.js shell, OpenAPI conformance, CI
workflow (written; not yet run, since there is no remote). Details:
[reports/M3_COMPLETION_REPORT.md](reports/M3_COMPLETION_REPORT.md).

## M4 plan (approved 2026-12-09 as drafted)

Goal (spec §07, §10, §11): before any routing strategy exists, RailIQ can say for every payment
**which processors are allowed, what each would cost, and how likely each is to approve**,
from configuration and logged observations only. Smart selection between them is M5.

**1. Capability registry and eligibility engine** (ELIG-01…04, CRED-03, CRED-04)

- Versioned config, also stored in Postgres: `processors` (global capabilities) separate from
  `processor_accounts` (what NovaCommerce's account actually enables): status, currencies,
  networks, token types, acquiring regions, min/max amount, channel, authentication support,
  capture methods.
- Pure `evaluateEligibility(payment, credential, accounts, rules)` returning eligible candidates
  plus exclusions with reason codes (`account_paused`, `currency_not_enabled`,
  `network_not_enabled`, `credential_not_portable`, `amount_out_of_range`,
  `authentication_not_supported`, `credential_expired`, …). It replaces M3's `staticRoute`.
- Mandatory rules that no policy can switch off: expired credential; PSP token only on its
  own PSP; issuers in GB/DE (SCA region, a public, router-visible rule) only on accounts that
  support authentication. A health/circuit-breaker hook is stubbed to "allow" until M6.
- Credential metadata lookup module returns pre-route fields only.

**2. Versioned pricing engine** (PRICE-01…03; fee-change scenario per ADR-014)

- `pricing_agreements` are immutable once active, with non-overlapping effective periods
  enforced by a database exclusion constraint. Components: blended %, fixed success fee,
  cross-border %, FX %, failed-attempt fee.
- `estimateFee(payment, account, at)` returns a component breakdown in minor units (HALF_UP),
  the fee currency, the pricing version and an `fx_snapshot_id`. Fixed fees are defined in USD
  and converted through the stored FX snapshot.
- Every attempt stores `estimated_fee_minor`, the breakdown and the pricing version. The
  `actual_fee_minor` column exists but stays empty until M12, and estimates are never
  overwritten.
- Fee-change scenario: a v2 agreement for one PSP takes effect at a virtual time. Payments
  before it keep v1 economics (tested).
- Hypothetical rates (owner-adjustable): A 2.9% + $0.30, B 2.5% + $0.30, C 2.2% + $0.30
  (spec §11 fixture); cross-border +1.0% (A, B) / +1.5% (C); FX conversion +1.0% when the
  presentment currency ≠ USD settlement; failed-attempt fee $0.05 on C only (so D ≠ 0 is
  exercised).

**3. Bootstrap observations** (EST-01, EST-02, CRED-06)

- 30,000 seeded **October 2026** requests over the same synthetic customers and credentials.
  They're kept separate from the November evaluation data so the estimator never trains on
  the period it's judged on.
- Each request is allocated across its _eligible_ processors (≈34/33/33 when all three
  qualify), stratified by segment. It is executed on that processor only. The record keeps
  the allocation probability, pre-decision features, raw and normalized codes, latency, fee
  estimate, pricing/policy versions and finality.
- Labels: approved; issuer-declined; technical failure; requires_action; unknown resolved by
  a status lookup at the end of the run; still-unresolved. The approval target uses issuer
  decisions only. Every other label is counted and reported, never silently dropped.
- Written to a `routing_observations` table and to a hashed JSONL dataset for reproducible
  CLI runs (`npm run bootstrap`).

**4. Hierarchical beta-binomial estimator** (EST-03, EST-04)

- Levels: issuer+country+network+funding+PSP → country+network+PSP → region+PSP → PSP →
  merchant fallback. Regions: US→NA, GB/DE→EU, BR→LATAM, IN→APAC, GH→AFRICA.
- Formula: p̂ = (s + k·p_parent)/(n + k). The prior strength k and the minimum-n threshold are
  chosen by log-loss on a time-based hold-out (the last 7 days of October), and the grid and
  result are recorded.
- Output: probability, n, window, the fallback level actually used, a 90% credible interval
  and the model version (hash of data + parameters). Time decay is documented but off in v1;
  adaptive windows come in M10.
- An evaluator-only calibration report compares estimates with the hidden targets. RailIQ
  never reads those targets.

**5. Wire into the API (no strategy change yet)**

- `POST /payments` still selects by static preference (strategies arrive in M5). It now
  persists a full `routing_decisions` record: every candidate with eligibility, predicted
  approval and evidence, fee breakdown and expected contribution
  E = p·(V·m − F) − (1 − p)·D, plus exclusions, versions and the tie-break rule.
  `GET /payments/{id}/attempts` returns it.
- `npm run score -- --credential … --amount … --currency …` scores one payment against every
  eligible processor without executing any (the spec's UK Mastercard acceptance case).

**Tests:** eligibility reason codes, including the spec's alternative EUR-150 config where C is
excluded, and the all-excluded no-route case. Pricing fixture ($3.20 / $2.80 / $2.50;
$24.92 / $26.38 / $25.03 contribution example). Rounding across JPY/KWD. Version immutability
and non-retroactivity. Bootstrap reproducibility (dataset hash), allocation balance and that
only chosen routes are stored. Estimator: 3/3 never gives 100%; deterministic fallback by level;
the no-history merchant fallback; leakage guard (no October-hold-out or November data in
training). API decisions persisted on both stores.

**Out of scope:** strategy selection, retries and failover (M5); health and circuit breakers
(M6); actual fee records and reconciliation (M12); ML models (M9).

**Owner decisions (approved as drafted):** (a) the hypothetical rate card above; (b) bootstrap as a
separate October request stream; (c) fee-change scenario: PSP B moves from 2.5% to 2.9% on
2026-11-20. Outcome: [M4 completion report](reports/M4_COMPLETION_REPORT.md).

## M3 plan (approved 2026-12-09: Docker + Supabase)

**Owner decision needed first:** local PostgreSQL. Recommended: install Docker Desktop so the
Supabase CLI can run a local Postgres + Auth stack matching the target hosting. Alternative:
a native Postgres (e.g. Homebrew) with plain SQL migrations, which leaves Supabase Auth/RLS
testing until later.

1. Add Next.js (App Router) + Tailwind at the repo root (ADR-002), `server-only` guards,
   Zod-validated env loader (SET-02), separate dev/test configs.
2. Migrations for merchants, credentials, processors/accounts, payments, payment_attempts,
   payment_events, operations, api_keys, audit_logs with the constraints in DATA_DICTIONARY §2.
3. Canonical payment state machine (pure, exhaustively tested) and a Postgres attempt store
   that keeps the M1 recorder semantics (intent before call, short transactions).
4. `/api/v1/payments` create / get / attempts / capture / cancel with test API keys (hashed),
   merchant-API idempotency (key + request hash, 409 on conflict), correlation IDs and
   structured errors. Routing is the static preference with no failover until M5.
5. OpenAPI conformance test; integration tests against an isolated test database.
