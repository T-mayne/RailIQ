# Architecture Decision Records

Format: context → decision → consequences. Decisions are recorded before the change they
govern. Superseded decisions stay in the log.

## ADR-001 Modular monolith (2026-12-09, accepted)

**Context.** Spec §03 asks for a modular monolith and warns against premature microservices.
**Decision.** One repo and one deployable app with enforced internal module boundaries
(`lib/`, `simulator/`, later `app/`, `ml/`).
**Consequences.** Simple deployment and testing; boundaries enforced by lint + tests rather
than network hops. A separate model service is only considered after documenting trade-offs (M9).

## ADR-002 Milestone 1 is a TypeScript library + CLI; Next.js arrives in M3 (2026-12-09, accepted)

**Context.** Spec §29 restricts Phase 1 to the simulation slice and says no dashboard yet.
Next.js adds ~hundreds of transitive packages and a build pipeline the slice does not use.
**Decision.** Initialize a strict TypeScript project (Vitest, ESLint, Prettier, Zod, tsx) with
the target directory layout. Add Next.js, Tailwind, shadcn/ui and Playwright in M3 in place at
the repo root, so `lib/` and `simulator/` paths do not move.
**Consequences.** Smallest dependency surface now. `npm run build` is a `tsc` emit today; it
becomes `next build` (plus the library type-check) in M3. Deviation from the stack list is
temporary and intentional.

## ADR-003 In-memory stores for M1; PostgreSQL in M3 (2026-12-09, accepted)

**Context.** Spec §04 allows in-memory/local persistence for the first vertical slice and
requires migrations before persistent MVP features. No Postgres or Docker is installed on the
development machine; spec forbids requiring a paid account for the first slice.
**Decision.** `InMemoryAttemptStore` and in-memory provider stores, with the same invariants the
DB will enforce (unique operation keys, intent-before-call). M3 introduces Supabase CLI local
Postgres (requires Docker) or a documented alternative.
**Consequences.** No durability or concurrency guarantees in M1; crash-recovery tests move to M5.

## ADR-004 Order-independent seeded randomness (2026-12-09, accepted)

**Context.** Spec §05/§18: strategy execution order must not change potential outcomes.
**Decision.** All draws via `rngFor(seed, ...labels)`: FNV-1a + fmix32 derive a 128-bit seed
for an sfc32 generator per label tuple (e.g. `("route_outcome", payment_id, provider_id)`).
No shared mutable stream. `Math.random()` is not used in engine or simulator.
**Consequences.** Any payment/provider outcome can be computed in isolation; reproducible across
runs and arms. Not cryptographic (not needed). Changing a label changes the world; labels are
part of the versioned scenario contract.

## ADR-005 Conditional approval model with shared latent conditions (2026-12-09, accepted)

**Context.** Spec §06 requires base rates, segment adjustments and shared failures without
double counting, and shared issuer conditions that persist across providers.
**Decision.** `target_i` (segment/base + adjustments) is the marginal approval on provider i;
a shared decline probability `q = 0.6·(1 − max target)` is drawn once per payment; route-specific
approval `p_i = target_i/(1−q)`. See SIMULATION_SPEC §4.
**Consequences.** Marginal rates match the configured matrix exactly; ~60% of the best route's
declines are unrecoverable everywhere, so naive retries cannot "win" artificially. The 0.6
fraction is an assumption to vary in experiments.

## ADR-006 Provider persists true outcome before delivery (2026-12-09, accepted)

**Context.** Spec §06/§13: an authorization can succeed at the provider while RailIQ gets no response.
**Decision.** `SimulatedProcessor` records the outcome and idempotency entry first, then
decides whether the response is delivered (timeout, lost response): or, for a lost request,
records nothing. Status lookup has explicit `definitive` flag; `not_found`/`unavailable` are
non-definitive. Replays with the same key return the stored true result.
**Consequences.** RailIQ must model `unknown` and verify by stable reference; tests prove a
`not_found` is never treated as failure.

## ADR-007 Integer minor units with BigInt FX and HALF_UP (2026-12-09, accepted)

**Context.** Spec §04/§08: no floating-point money; currency-specific exponents; explicit rounding.
**Decision.** `amount_minor` safe integers; FX rates stored as integers ×10⁸ in an immutable
snapshot; conversion computed exactly in BigInt with one HALF_UP rounding at the end.
JPY (0) and KWD (3) included to prove exponent handling.
**Consequences.** Deterministic, auditable money math. Fee computation (M4) reuses `divRoundHalfUp`.

## ADR-008 Dependency versions pinned exactly (2026-12-09, accepted)

**Context.** Spec §01: select and lock compatible versions.
**Decision.** `npm install --save-exact`; lockfile committed. Versions at M1: TypeScript 6.0.3,
Vitest 5.1.2, ESLint 10.16.0, typescript-eslint 8.75.0, Prettier 3.10.2, Zod 4.6.7, tsx 4.23.15,
@types/node 26.6.11; Node 24.14 runtime.
**Consequences.** Reproducible installs; upgrades are explicit decisions.

## ADR-009 Amount distribution cap and presentment currency (2026-12-09, accepted)

**Context.** Spec §05 gives "$500+ 2%" with no upper bound and does not define presentment
currency for non-US issuers.
**Decision.** Cap the top bucket at $1,500 (log-uniform). Present local currency with a
per-country probability (GB 80%, DE 85%, BR 70%, IN 60%, GH 50%), else USD.
**Consequences.** Measured mean $102.42 (target ≈ $100, reported, not forced). INR/GHS volume
exists, so currency-eligibility gaps (e.g. GHS unsupported) occur naturally in later experiments.

## ADR-010 Simulation fault injections are hidden-world controls (2026-12-09, accepted)

**Context.** Spec §21 Simulator screen requires scenarios like "timeout after approval" and
"insufficient funds"; the demo must show these deterministically without scripting fake output.
**Decision.** Scenario `injections` change only the hidden world for a given payment/provider
(first delivery). RailIQ code receives them through the same contract as natural events.
**Consequences.** Demonstrations are real engine behaviour; natural (non-injected) batches are
also shown so the injected cases aren't the only evidence.

## ADR-011 Blocked cards consume the shared-decline budget (2026-12-09, accepted: bug fix)

**Context.** M2 simulator QA (100k requests × 3 providers) found observed approval below the
hidden target in most segments, flagged at |z| = 5.2 for PSP A US Visa. Cause: the persistent
blocked-card condition (0.3% of credentials) was applied in addition to the shared-decline
probability q, breaking the documented identity P(approve on i) = target_i.
**Decision.** Treat q as the total shared-decline probability: blocked (b) first, then other
shared conditions with q' = (q − b)/(1 − b). The 0.995 probability ceiling guarantees q ≥ b
(guard test added).
**Consequences.** QA re-run: no segment flagged at |z| > 3; z-scores balanced around zero. M1
natural-batch figures were produced with the biased model. They were illustrative only and are
superseded; the M1 report is left unchanged as a historical record, with a note added.

## ADR-012 Time-windowed, segment-scoped scenario conditions (2026-12-09, accepted)

**Context.** Spec §06/§14/§16 requires outages, partial regional/account degradation,
capacity limits, drift and correlated outages on a virtual clock.
**Decision.** `Scenario.windows[]` with `[start, end)`, provider or `"*"`, optional scope
(issuer country, currency, network). `resolveConditions` merges static and active window
conditions with fixed rules (OR, AND, multiply, add, min, max). Provider-wide queries
(e.g. `getHealth`) ignore scoped windows.
**Consequences.** Scenarios are declarative, versioned data. Self-reported health can be
"operational" while a region is degraded, which is realistic and forces RailIQ (M6) to rely
on its own observed metrics.

## ADR-013 World v2: issuer-local time of day; v1 stays reproducible (2026-12-09, accepted)

**Context.** M1 used one UTC diurnal profile (a known simplification). Changing v1 would
break reproducibility of the M1 dataset.
**Decision.** Add optional `diurnal_mode`/`utc_offset_hours` to the schema (absent in v1, so the
v1 object and hash are unchanged). `novacommerce.world.v2` uses issuer-local mode with exact
country apportionment and per-country customer pools. v2 is the default
(`NOVACOMMERCE_WORLD_CURRENT`); `--world v1` reproduces M1. A regression test pins the v1 CSV hash.
**Consequences.** Country mix is now exact rather than sampled. Generator version is bumped to v2.

## ADR-014 Fee-change scenarios deferred to M4 (2026-12-09, accepted)

**Context.** The M2 plan listed fee changes. Fees are router-visible pricing configuration
(spec §11), and actual fee records belong to reconciliation (M12). No pricing engine exists yet.
**Decision.** Implement fee-change scenarios with the versioned pricing engine in M4, as a
pricing-version change at a virtual time, plus actual-fee variance for reconciliation in M12.
**Consequences.** Scenario C (pricing change) in the experiment lab depends on M4.

## ADR-015 Simulated webhook signing; verification lives in RailIQ (2026-12-09, accepted)

**Context.** Spec §06/§14: signed, trusted event delivery with duplication and reordering.
**Decision.** Timestamped HMAC-SHA256 over the raw body (`t=…,v1=…`), modeled on common
provider schemes without claiming any provider's exact format. Signing is in the simulator
(`simulator/events/delivery.ts`); verification is in `lib/events/signature.ts` because
verification is RailIQ's responsibility. The Stripe sandbox (M11) will use Stripe's official
verification instead.
**Consequences.** M6 ingestion can be tested end-to-end against realistic adversarial delivery
(duplicates, reordering, drops, tampering, stale timestamps).

## ADR-016 Local database: Supabase CLI on Docker Desktop (2026-12-09, accepted)

**Context.** M3 needs PostgreSQL. ADR-003 deferred it because no Postgres or Docker existed.
**Decision.** Use Docker Desktop with the Supabase CLI (pinned npm dev dependency
`supabase@3.5.0`) to run a local Postgres 17 + Auth stack matching the target hosting.
Migrations live in `supabase/migrations/`. The server refuses non-local database URLs in M3.
**Consequences.** Docker Desktop must be installed (admin password; check its licence terms).
Without a database, Postgres-backed tests are skipped and reported as skipped. CI uses a plain
`postgres:17` service with the same migrations (creating the `anon`/`authenticated` roles first).
On this machine Docker Desktop did not link its CLI into the PATH; the README documents the fix.
Tests run against a separate `railiq_test` database, recreated from the migrations on every
`npm run test:db`, and the fixture refuses the dev database. This was added after a test run wiped
the seeded dev data during M3. Supersedes ADR-003 for
persistence (in-memory stores remain for tests and simulations).

## ADR-017 Postgres driver `postgres` (porsager) (2026-12-09, accepted)

**Decision.** Use `postgres@4.3.0`: zero runtime dependencies, tagged-template parameters (no
string-built SQL), and transactions via `sql.begin`. No ORM. bigint columns are converted to JS
numbers only after a safe-integer check (amounts are ≤ 10^12).

## ADR-018 Framework-agnostic API handler behind Next.js (2026-12-09, accepted)

**Context.** Spec §19 names Next.js route handlers. Tests should not need a running server.
**Decision.** `lib/api/payments-api.ts` exposes `createApiHandler(deps): (Request) => Response`
using WHATWG Request/Response. One Next.js catch-all route (`app/api/v1/[...path]/route.ts`)
delegates to it. `server/runtime.ts` (marked `server-only`) is the single composition root that
wires lib/ to the simulated providers. lib/ may not import server/, app/, next or react
(ESLint + boundary test). Next.js uses its own `tsconfig.next.json`. No Tailwind until the UI
milestone (M7).
**Consequences.** The same code is tested in Vitest and served by Next.js. The persistence port
(`PaymentStore`) has memory and Postgres implementations that run the same test suite.

## ADR-019 `cancel_pending` status (2026-12-09, accepted: deviation from API_SPEC status list)

**Context.** Without an in-flight state, a cancel and a capture racing on one authorized payment
could both reach the provider (void succeeds, then local capture state disagrees with provider).
**Decision.** Add `cancel_pending` (authorized → cancel_pending → cancelled | authorized),
mirroring `capture_pending`. Both are entered by compare-and-set, so only one operation can
leave `authorized`. A `requires_action` payment cancels locally (no authorization exists).
**Consequences.** API status enum gains one value (OpenAPI updated). Tested: capture/cancel race
always ends with local state matching provider state.

## ADR-020 M3 merchant API scope and semantics (2026-12-09, accepted)

**Decision.**

- Routing is the merchant's static preference (A → B → C) over router-visible account
  capabilities (`lib/config/processor-accounts.ts`, replaced in M4 by ADR-021/025), with **no failover**: one attempt per
  payment. Exclusions and versions are recorded as routing evidence.
- Manual capture only, full amount only (partial capture and automatic capture are V2).
- Idempotency: (merchant, environment, operation type, key) unique; request hash over canonical
  JSON of path + body. Replays return the stored body with HTTP 200 and
  `Idempotent-Replayed: true`; a different payload → 409 `idempotency_conflict`; an unfinished
  original → 409 `idempotency_in_progress` (retryable).
- `GET /payments/{id}` performs lazy verification of `unknown`, `capture_pending` and
  `cancel_pending` using an authoritative provider status lookup. Only definitive statuses
  change state.
- If the server crashes mid-operation, the operation stays `in_progress`; the recovery job that
  resumes or reconciles it is M6 (known limitation).
- Test API keys: `rk_test_` + 32 random bytes, stored as SHA-256 only; live-looking keys rejected.

## ADR-021 Two-layer capability registry; amount limits in USD-equivalent (2026-12-09, accepted)

**Decision.** `lib/eligibility/registry.ts` holds versioned configuration in two layers:
global provider capabilities (`processors`) and what NovaCommerce's account actually enables
(`processor_accounts`). A validator rejects any account that enables something its provider
does not support. Hypothetical values chosen so each exclusion path is exercised by real data:
PSP C supports BRL globally but the merchant account does not enable it
(`currency_not_enabled`); C's account is capped at USD 1,000 per payment
(`amount_out_of_range`). Limits are compared in USD-equivalent minor units using the stored FX
snapshot. Mandatory rules no policy can disable: an expired credential is never sent; a PSP
token only goes to its own PSP; GB/DE issuers (SCA region, a public rule) only go to accounts
with authentication enabled. Supersedes `lib/config/processor-accounts.ts` (removed).
**Limitation.** GB/DE authentication is a router-side eligibility rule only; the 3DS flow is V2.

## ADR-022 Pricing book, fee rounding and contribution arithmetic (2026-12-09, accepted)

**Decision.** `lib/pricing/` stores immutable agreements with `[effective_from, effective_to)`
periods. A rate change is a new agreement version; overlaps are rejected in code and by a
Postgres exclusion constraint (`btree_gist`). Fees are computed in the payment's presentment
currency: each component (percentage, USD-defined fixed fee converted via the FX snapshot,
cross-border when issuer country ≠ acquiring country US, FX when presentment ≠ USD settlement)
is rounded HALF_UP separately and then summed, so breakdowns always add up. Expected
contribution E = p·(V·m − F) − (1 − p)·D is computed in exact integer arithmetic with p
quantized to parts-per-million (spec example reproduced: 2492 / 2638 / 2503).
**Limitation (stated).** E assumes a successful authorization is captured; fees are estimates
until reconciliation (M12).

## ADR-023 Bootstrap design: stratified permuted blocks, issuer-decided target (2026-12-09, accepted)

**Decision.** 30,000 October-2026 requests over the local world's customers and credentials
(generator `stream` option; v1/v2 November outputs unchanged, locked hashes still pass).
Within each stratum (issuer country × network × eligible set) processors are assigned by
seeded permuted blocks, so counts differ by at most one and the allocation probability is
exactly 1/k. Unknown outcomes are resolved by an authoritative status lookup after the run;
4 remained unresolved and are labelled as such. The approval target uses issuer decisions only
(approved vs issuer_declined); technical, capability, requires_action and unresolved outcomes
are counted and reported, never dropped silently. Observations reach Postgres through
`npm run db:seed` (not a `--db` flag on the bootstrap script, as the plan suggested).

## ADR-024 Estimator tuning result and interval approximation (2026-12-09, accepted)

**Decision.** Grid k ∈ {1 … 5000} × min_n ∈ {1, 10, 30, 100}, time-based hold-out (train 1–24
Oct, score 25–31 Oct, n = 6,133). The best was k = 500, min_n = 1 (log-loss 0.21114 vs 0.22572
worst). The grid was widened once after the first run chose its upper edge (k = 200); both
runs are reported. The final model retrains on all of October as of 2026-11-01.
**Consequences / limitations.** With k = 500, segment counts of ~100–200 move estimates only
partially away from the parent level, so the "issuer" fallback level reported in evidence means
"the most specific level with data", not "estimated from issuer data alone". The 90% interval
is a normal approximation to the level's beta posterior and inherits the prior's strength; it
is narrower than raw-count uncertainty would suggest. Time decay is off in v1.

## ADR-025 M4 API changes: decisions persisted, attempts response shape (2026-12-09, accepted)

**Decision.** Selection stays static preference (`static_preference.v2`), but every create now
persists an append-only `routing_decisions` row before the provider call: every eligible
candidate with predicted approval, evidence, interval, fee breakdown and expected
contribution, plus exclusions, all versions, tie-break rule and selection propensity. A
no-route create also records a decision (no attempt). `GET /payments/{id}/attempts` returns
`routing_decisions` in place of M3's `routing` event summary (breaking change to an unreleased
prototype API; OpenAPI 0.3.0). Attempts carry `account_id`, `estimated_fee_minor`,
`fee_breakdown`, `pricing_version` and `actual_fee_minor` (null until M12); a trigger makes the
estimate immutable. When every processor is excluded because the credential expired,
`failure_reason` is `credential_expired`. Without a trained model file the server uses the
merchant's no-history probability (0.90), visible as `merchant_fallback` in evidence.
Migration 2 adds NOT NULL columns without backfill: run `npm run db:reset` then `db:seed`.

## ADR-026 M5 routing strategies, tie-break chain and latency estimate (2026-12-09, accepted)

**Decision.** Seven strategies (static_primary, static_failover, round_robin, least_cost,
highest_approval, lowest_latency, expected_contribution) rank only the candidates that passed
mandatory eligibility. Each has one primary objective; ties fall through a fixed chain:
expected contribution → probability → fee → merchant preference → provider id, and the rule
that decided is stored (`tie:*`, `primary_objective`, `single_candidate`, ...). No weighted
sums. Round robin is a stateless seeded hash of the payment id (`rngFor("round_robin.v1",
payment_id)`) over the preference-ordered eligible set, propensity 1/k; static strategies have
propensity 1. Latency uses `median_latency.v1`: the median of bootstrap observations per
region+PSP (min n 30), falling back to the PSP median and then a documented 400 ms default; the
fallback level is recorded as evidence. **Consequences.** Decisions are reproducible from the
stored evidence. Round robin does not balance exactly (hash, not counter), which avoids shared
state; balance is checked statistically in tests.

## ADR-027 Routing policies: immutable versions, pinning, rollback by copy (2026-12-09, accepted)

**Decision.** `routing_policies` rows are immutable once written (trigger); status moves only
draft → active → archived; at most one active per merchant+environment (partial unique index);
rows are never deleted. Activation is one transaction that archives the previous version and
writes `audit_logs`. Rollback creates a NEW version copied from an old one (`based_on`), so
history is never rewritten. A payment stores `policy_version` resolved at request start;
retries, verification and recovery use that pinned version even if a newer one is activated.
Validation is strict (unknown fields rejected, mandatory eligibility rules cannot be switched
off), PSPs must exist, `retry_budget` ∈ {0,1}; static_primary requires 0 and static_failover
requires 1 so the benchmark arms mean what they say. Policies can only narrow the eligible set
(country, network, USD-equivalent amount). With no active policy the built-in default applies
(`builtin_default`: expected_contribution, retry 1). Management is a CLI in M5 (`npm run
policy`); the admin UI is M7.

## ADR-028 Retry and unknown-outcome rules (2026-12-09, accepted)

**Decision.** At most one extra attempt (DB constraint `attempt_index ≤ 2`), only after a
CONFIRMED failure whose normalized reason maps to `retry_alternative`
(processor_unavailable, confirmed_technical_failure, route_not_supported, the last also raises
an alert because eligibility should have prevented it), to a processor not yet tried, with
budget left. Issuer declines are never retried in V1. An unknown outcome is verified on the
original provider; it is never failed over (a `failover_blocked_unknown` guard event records
each time the policy would otherwise have allowed one). If verification later confirms a
technical failure, the retry may then happen; if it stays unknown, the payment stays `unknown`
and an unresolved item is queued. The retry decision's contribution treats the first attempt's
fee as sunk. **Authentication.** `POST /payments/{id}/authentication` resumes the SAME attempt
on the SAME provider with a new provider operation key `<attempt key>:resume`; there is no
failover after authentication (including `authentication_failed`). The customer's outcome is
simulation-only (`simulated_result`), wired in the composition root, never in `lib/`.

## ADR-029 Operation leases, crash recovery and the unresolved queue (2026-12-09, accepted)

**Decision.** Every mutating operation is claimed with `lease_owner`/`lease_expires_at`
(default 30 s) and the lease is renewed before each provider call; a worker that lost its lease
stops. `recover()` takes over expired leases (exclusive compare-and-set) and finishes each
operation from durable state: no payment → release the key; `routing` with no attempt → route
now; an attempt already recorded → resend with the SAME provider operation key (the provider's
idempotency returns the original result or executes once); final state → only complete the
operation with the reconstructed response. Capture/cancel crashes are never re-decided: their
pending state is queued for verification. Unresolved items are re-checked with exponential
backoff (30 s doubling, 15 min cap) up to 6 checks, then marked `exhausted` for manual review,
never guessed as failed. Test-only fault hooks (`after_intent`, `after_send`, `after_persist`)
throw `SimulatedCrash`. **Where recovery runs.** The simulated providers keep state inside the
server process, so recovery runs there: `npm run recover` calls the simulation-only
`POST /api/internal/recover`, authenticated by `RAILIQ_ADMIN_TOKEN` (generated into `.env.local`
by `db:seed`; internal routes return 404 without it). Scheduling is M6. **Limitation.** A
capture that crashed before reaching the provider ends as `exhausted` (status still
`authorized` at the provider) rather than being re-sent.

## ADR-030 Duplicate accounting and simulated fault control (2026-12-09, accepted)

**Decision.** Append-only `idempotency_guard_events` record each prevented duplicate
(idempotent replay, in-progress, conflict, duplicate order), each refused unsafe failover and
each stale transition. `npm run report:duplicates` reports attempted, prevented and actual
duplicates separately; "actual" is computed from attempts and payments (payments with >1
authorized attempt, orders with >1 payment) and must be 0. For the live smoke test, the server
exposes `POST /api/internal/simulation/faults` (admin token) that arms a one-shot injection on
the next authorization, technical failure, outage, lost response, lost request,
authentication required. RailIQ only ever sees the provider's responses.

## ADR-031 Processor health, circuit breakers and the multi-region veto (2026-12-09, accepted)

**Decision.** `lib/health/monitor.ts` keeps rolling 60 s windows (twelve 5 s buckets) per
processor account × region (`acct|EU`) and per account (`acct|*`). Each scope has a
`CircuitBreaker` (`lib/health/breaker.ts`, config `breaker.v1`):

- It opens when the window has at least 30 requests and the infrastructure error rate (technical
  failures plus timeouts, over requests submitted) is 5% or more.
- Issuer declines and successes are counted but never treated as failures.
- After a 30 s cooldown it moves to half-open: 5 sequential probes (concurrency 1, each expiring
  after 20 s), and all 5 must succeed to close it.
- A failed probe reopens it and doubles the cooldown, capped at 240 s.
- On closing, traffic ramps back 25% → 50% → 100%, with each step lasting 60 s. Admission within
  a step is a deterministic hash of the payment id (`rngFor("breaker_ramp.v1", id)`).
- A failure during the ramp reopens it (`ramp_failure`).

A blocked processor becomes a `health_blocked` exclusion before scoring, and the health check is
stored on the routing decision (`routing_decisions.health`). The retry alternative must also be
healthy. If every eligible processor is blocked, the payment fails with `no_healthy_route`
(HTTP 503, retryable). No authorization is attempted, so the order id stays reusable (decision
A). Breakers never block status lookups, capture, cancel, authentication resume or webhooks
(HEALTH-04). Every transition is written to append-only `circuit_breaker_events`, and each
completed minute to `health_windows`.

**Multi-region veto (found by tests).** The account-wide scope reaches 30 samples before any
single region does, so on its own it opened during a one-region incident and blocked healthy
regions. Fix: the account-wide breaker may open only while at least two of that account's
regional scopes are failing at or above the threshold.

**Known limitations.**

- Breaker state lives in one server process (single instance only). A multi-instance deployment
  would need shared state, for example in Postgres or Redis.
- A processor that receives fewer than 30 requests per minute can never open its breaker
  (pinned by a unit test). In the outage demo, expected-contribution routing sent PSP A about
  12/min, so failover, not the breaker, carried that arm.
- At the 5% threshold, baseline technical-error noise occasionally trips a busy scope for 30–40 s
  (seen in the outage demo). Tuning the thresholds is M8 experiment work.

## ADR-032 Webhook ingestion: durable receipt, dedupe, stale protection, dead letter (2026-12-09, accepted)

**Decision.** `POST /api/v1/webhooks/providers/{provider}` is authenticated by signature, not by
API key.

Before anything is stored, the request is checked in this order:

1. Body at most 64 KiB.
2. HMAC-SHA256 over the raw bytes (`x-railiq-sim-signature: t=…,v1=…`), timestamp within
   5 minutes.
3. Payload parsed against an allow-list schema, which also redacts it.
4. The provider in the path matches the provider in the body.

Each rejection is counted in `webhook_rejections` and nothing else is stored.

Accepted events are inserted into `provider_events` with primary key (provider, event_id) and
then acknowledged with 200. A redelivery only increments `delivery_count` and is never reapplied.

Processing uses the pure decision table `lib/events/apply.ts`:

- An event whose sequence is at or below the highest processed sequence for that provider
  reference is `ignored_stale`.
- Events for in-flight states are deferred.
- An authorization result resolves an `unknown` payment through the same path as a status lookup.
- A failure that contradicts `authorized`/`captured`, or an authorization on a non-active
  attempt, is a `conflict`. It triggers a status lookup that is stored with the event and never
  overwrites the payment.
- Capture and void events can only move a payment forward.
- Refund events are `ignored_unsupported` (refunds arrive in a later milestone).

Processing errors retry with backoff of 5 s · 2^(n−1) and move to `dead_lettered` after 5
attempts. `npm run events -- replay` re-runs failed, dead-lettered or conflict events only.

Provider event content is immutable and can never be deleted (enforced by a database trigger).
Signing secrets are synthetic, derived per provider from `RAILIQ_SIM_WEBHOOK_SECRET` (generated by
db:seed and git-ignored).

## ADR-033 Scheduler, timeout rule and order-id reuse (2026-12-09, accepted)

**Decision.**

- The server runs an in-process worker every `RAILIQ_WORKER_INTERVAL_MS` (default 5000; 0
  disables it; passes never overlap), started from `instrumentation.ts`. Each pass delivers due
  simulated webhooks through the same HTTP handler a real provider would call, then runs
  `service.tick()`: due provider events, recovery, breaker timers and health-window persistence.
  The CLIs stay available for immediate passes (decision C).
- A simulated authorization whose latency is over `timeout_ms` (8 s) is treated as a client
  timeout: the outcome is `unknown` with no provider reference, never a failure, and it counts
  towards the timeout rate (decision B).
- The unique order constraint becomes a partial unique index that skips payments which failed
  without any attempt (`no_healthy_route`), so the merchant can retry the same order once a route
  is healthy again. A payment with any executed attempt still blocks the order.
- Simulation controls (`/api/internal/simulation/scenario`: outage, degraded, slow, clear) and
  `/api/internal/health` and `/api/internal/events/replay` use the admin token only, and return
  404 when it is not configured.

## ADR-034 Central metrics over one fact set (2026-12-10, accepted)

**Decision.** All analytics are computed by pure functions in `lib/analytics/compute.ts` over
"payment facts" (`lib/analytics/facts.ts`). A fact is one payment with its credential
metadata, attempts, first-decision strategy, first-outcome time and an "ever unknown" flag.
Facts are loaded by one scoped store query (`listPaymentFacts`) with the same shape on both
stores. Each metric is declared in `lib/analytics/definitions.ts` with:

- its numerator and denominator;
- whether it is counted by payment or by attempt;
- caveats, and a `modeled` flag.

KPIs, breakdowns, the transaction list, CSV export and its drill-downs all filter the same
facts with the same predicates (`PREDICATES`). That is why a KPI and its drill-down cannot
disagree.

Choices that need stating:

- **Eventual authorization** keeps `no_healthy_route` in the denominator (eligible but not
  served). Only no-eligible-route and expired-credential payments are excluded.
- **First-attempt authorization** is reported with both denominators: payments with a first
  attempt, and all requests.
- **Fees** are pre-call estimates over all submitted attempts and are labelled modeled.
  Actual-fee variance shows "unavailable" until M12.
- **Contribution** = captured × margin − estimated fees, HALF_UP. Modeled losses are not
  supported.
- **Incremental contribution** and the north-star metric are **not computed**: they need the
  controlled comparisons of M8.
- **Processor filter:** keeps payments with any attempt on that processor; attempt metrics then
  count only that processor's attempts.

**Trade-off.** Aggregating in TypeScript means loading every fact for the selected period. It
is capped at 250,000 payments (422 `result_too_large` above that). That is fine at prototype
scale and guarantees identical results on both stores. Materialised summaries would be the
next step, and only when the volume justifies them.

## ADR-035 Local demo sessions and server-side roles (2026-12-10, accepted)

**Decision.**

- **Sign-in:** the console signs in by choosing one of three seeded synthetic users (viewer,
  analyst, admin). There are no passwords because this is local only. Real authentication
  arrives with deployment (M14).
- **Session token:** an HMAC-SHA256-signed token (`RAILIQ_SESSION_SECRET`, generated by
  db:seed) in an `HttpOnly; SameSite=Strict` cookie with an 8 h expiry.
- **Per request:** the server re-reads the user, so disabling a user or changing a role takes
  effect immediately.
- **Permissions:** a single table in `lib/auth/session.ts` is checked on every action inside
  the API handler, never in the UI.
  - viewer: read and export;
  - analyst: adds simulate and draft-policy;
  - admin: adds activate-policy, simulation controls and recovery.
  - API keys act as the merchant integration: read, export and simulate, nothing
    administrative.
- **CSRF:** cookie-authenticated mutations require an `Origin` equal to the request's own
  origin.
- **Pages:** server components call the same handler as integrations (`server/ui-api.ts`),
  forwarding only the session cookie. No page touches the database.
- **Headers:** CSP, frame denial, nosniff, referrer policy and permissions policy in
  `next.config.ts`.

Per-visitor isolated workspaces and quotas (SEC-05) are deferred to the public deployment
(M14). Scope is already merchant + environment on every row.

## ADR-036 Data runs and `npm run populate` (2026-12-10, accepted)

**Decision.**

- **Runs table:** a `runs` table (migration 5) with nullable `payments.run_id`. A run's
  identity is immutable; only its completion and final manifest can be recorded, once, and a
  run is never deleted.
- **Live run:** the live server tags API traffic with `run_live_simulation`, created by db:seed.
- **Populate:** `npm run populate` drives synthetic traffic through the **real** payment
  service against Postgres, on a virtual clock. That means routing, policy, retry, breakers,
  simulated webhooks over the real handler, recovery, captures and authentication completion.
  Defaults: 20,000 payments, scenario `psp_a_outage`, seed 42, 2026-11-12.
- **Reproducibility:** the run id is derived from the arguments, so the same arguments produce
  the same run and a second identical run is refused. A memory-store test proves two runs with
  the same arguments yield identical facts and summaries.
- **API key:** the CLI uses a throwaway synthetic key that is revoked afterwards. M8
  experiments will reuse runs for isolation.

**Run-scoped recovery (added during M7a verification).** Each run has its own clock: populate
and experiments use virtual time. The first live populate ran while the dev server was up. The
server's recovery worker, on the wall clock, saw populate's virtual-time leases as weeks expired
and took operations over mid-request (15 lease errors logged by about 8,000 payments). That run was stopped and discarded.

Fix:

- `operations.run_id` is set at claim time.
- `listExpiredOperations` and `listDueUnresolved` only return the calling service's run.
- A service therefore never recovers another run's work.
- Regression test on both stores (`resilience.test.ts`). The clean populate was then re-run
  with the server running beside it.

## ADR-037 Operations API and a narrow simulation-controls port (2026-12-10, accepted)

**Context.** M7b's screens operate the system: they start simulated processor conditions, manage
routing policies and submit scenario payments. `lib/` must not import `simulator/`, and the
router must never see hidden simulation parameters (rules 6 and the code boundaries).

**Decision.**

- **One API, no UI-only endpoints:** `lib/api/ops-api.ts` adds `/processors`,
  `/simulation/conditions`, `/routing/policies` (+ `/{id}/activate|rollback`), `/routing/preview`,
  `/audit` and `/credentials`. The console calls them with the session cookie; integrations
  call them with an API key. Same permissions, same audit.
- **Port, not import:** lib defines a `SimulationControls` interface (active windows, start,
  clear, bind a scenario to one payment). `simulator/runtime/controls.ts` adapts the local world
  to it; `server/runtime.ts` wires it in. Lib never learns how a condition is produced.
- **Presets only:** outage, degraded (technical errors ×24, latency ×2.5) and slow (latency ×40).
  Drift and fee changes are listed as unavailable: drift is an M8 experiment and a fee change
  needs a new pricing version.
- **Permissions:** conditions need `control_simulation` (admin); `/simulation/*` exists only in the
  simulation environment (404 elsewhere). Every start and clear is audited.
- **Preview** reuses the service's real `evaluate()` with a placeholder payment id. It stores
  nothing, calls no processor and does not reserve a breaker probe.

**Consequence.** A condition started in the console changes real routing: the breaker opens and
later decisions record `health_blocked`. Integration tests prove it on both stores; Playwright
and the live check prove it in the browser.

## ADR-038 Per-payment simulator scenarios (2026-12-10, accepted)

**Decision.** `POST /payments` accepts `metadata.simulation_scenario` (provider_outage,
technical_failure, insufficient_funds, suspected_fraud, authentication_required,
timeout_after_approval, request_lost).

- **Validation:** checked before the idempotency claim; rejected (400) outside the simulation
  environment or when no simulator is wired.
- **Binding:** bound to that payment id after the payment row is stored and before its first
  authorization, so concurrent traffic cannot pick it up (no global "next payment" flag). It is
  consumed by the first non-authentication authorize call.
- **Recording:** recorded in the payment's `created` event, so a trace always shows that an
  outcome was injected.
- **Simulator-only scenarios:** "duplicate submission" (same Idempotency-Key twice) and
  "unsupported route" (JPY) need no injection. The simulator screen uses the real API for both.

**Consequence.** Scenario payments pass through the same routing, retry, recovery and
never-reroute-unknown rules as any other payment. The scenario only decides what the simulated
processor answers.

## ADR-039 Audit scope and a shared policy lifecycle service (2026-12-10, accepted)

**Decision.**

- **Audit scope:** migration 6 adds `audit_logs.merchant_id` (FK) and `environment` (check), with
  an index. `/audit` lists only the caller's scope. Rows stay append-only (trigger unchanged).
- **One lifecycle service:** `lib/policies/service.ts` holds create-draft (validated against the
  capability registry), activate (drafts only; the store writes the activation audit row in the
  same transaction) and rollback. Rollback copies an earlier version into a **new** version and
  activates it, because history is never rewritten. The CLI (`npm run policy`) and the API both
  use it, so they cannot drift.
- **Permissions:** drafting needs `draft_policy` (analyst, admin); activation and rollback need
  `activate_policy` (admin).

## ADR-040 One runtime per process; run-scoped breaker history (2026-12-10, accepted)

**Context (found during the M7b live check).**

- **Second runtime:** an outage started through the API was missing from the Processors page.
  Next.js evaluates `server/runtime.ts` once per bundle (instrumentation, route handlers, server
  components). The module-level `runtime` variable therefore created a second simulated world,
  breaker set and background worker for page renders.
- **Mixed history:** the breaker incident log mixed the populate run's virtual-time transitions
  with the live server's.

**Decision.**

- **Singleton:** the runtime is stored on `globalThis` under `Symbol.for("railiq.runtime.v1")`,
  so a process has exactly one.
- **Run-scoped breaker events:** migration 6 adds `circuit_breaker_events.run_id` (FK runs). The
  service tags each transition with its run. `listBreakerEvents(limit, runId)` filters by run.
  `/processors` and the internal health endpoint show only the calling service's run.

**Consequence.** A condition appears on the page immediately after the click (verified live and
in Playwright). A regression test proves another run's transition is excluded. This is the same
principle as the M7a fix: each run has its own clock, so each run sees only its own operational
history.

## ADR-041 Common random numbers through shared request ids (2026-12-10, accepted)

**Context.** M8 decision C asks that every experiment arm meet the same potential outcomes for
the same synthetic request. The approved plan proposed a new hidden-side binding from payment to
request. While implementing it I found a simpler route with the same effect.

- **Existing keying:** every hidden draw is keyed by `(scenario seed, label, payment_id[,
provider])`: shared issuer condition, route outcome, technical error, latency,
  authentication.
- **Existing ids:** populate already assigns each payment the id of its population request.

**Decision.**

- **Shared ids:** each arm runs in its **own** in-memory store and simulated world, and its
  payments reuse the population's request ids (`pay_exp_<population>_<n>`). The same request
  therefore faces the same hidden draws under every arm, which is exactly common random numbers.
  Nothing hidden reaches the router: it already sees the payment id today, and outcomes derive
  from a keyed hash it cannot evaluate.
- **Naive resubmission (experiment E):** the naive comparator resubmits a failed request as a
  **new** payment. A simulator-only link (`linkResubmission(new, original)`) makes the new
  payment share the original's persistent issuer condition (insufficient funds, suspected fraud,
  blocked card). Route outcomes, technical errors and latency stay fresh draws for the new
  payment. This assumption is written into the experiment manifest.
- **Unchanged default:** unlinked payments behave exactly as before, so M1–M7 reproducibility
  is unchanged.

**Consequence.** No change to routing code. A test proves that the same request gets the same
shared condition and route outcome in two arms with different strategies.

## ADR-042 Experiment runner, storage and pre-registered definitions (2026-12-10, accepted)

**Decision.**

- **In-memory arms (M8 decision B):** each arm × seed runs the real payment service on a fresh
  `MemoryPaymentStore`, simulated world, breaker set and virtual clock, through the same traffic
  driver as `npm run populate` (`simulator/lab/traffic.ts`; in `scripts/` until M8b). Only results are stored.
- **Storage (migration 7):**
  - `experiments`: definition, SHA-256, status, manifest, paired comparisons;
  - `experiment_arms`: per arm × seed metrics, population hash, wall time.
  - A row is written as `running`, arms are appended as they finish, and the experiment leaves
    `running` exactly once (`completed`, `failed` or `cancelled`). Afterwards it is immutable and
    never deleted, so failed, cancelled and negative results stay on record.
  - The same definition is stored once; its id is `exp_<key>_<hash12>`.
- **Manifest:** git commit, a dirty flag, and a SHA-256 over every `.ts` file in `lib/`,
  `simulator/` and `scripts/` (so results from uncommitted code are still identifiable); model,
  latency model, scenario, pricing, registry, breaker, FX and world versions; population hashes
  per seed; the method text.
- **Pre-registration:** the reference definitions (`lib/experiments/catalog.ts`) fix each
  question, arm set and caveat before any result exists. A definition added after seeing a result
  must say so in its caveats. A null or negative result is reported, never re-run with a changed
  definition until it "works".
- **Performance fix needed for this:** the in-memory store and simulator scanned whole
  collections on hot paths (operations by id, attempts by provider key, pending webhooks, events
  by reference, first decisions, outbox), which made a run quadratic. 30k payments took 36.5 s per
  arm before the fix. After adding secondary indexes that hold the same objects, and an
  incremental outbox pull, it took 8.1 s; a 100k arm took ≈ 35 s and peaked at ≈ 2.0 GB.
  Semantics are unchanged (all 339 tests pass).

**Not stored:** experiment payments themselves. An arm can be replayed exactly from its manifest
when a per-payment trace is needed.

## ADR-043 Lab experiments as bounded in-process jobs (2026-12-10, accepted)

**Decision.** `POST /api/v1/experiments` starts a lab run inside the server process
(`simulator/lab/jobs.ts`, wired by `server/runtime.ts`), using the same runner and storage as the
CLI.

- **Bounds:** at most 5,000 requests, 3 seeds and 2–4 arms. Scenarios come from the reference
  library only. Arms are built from fixed settings (strategy, retry, breaker, estimator, pricing).
  The unsafe naive-resubmission comparator is not reachable from the API.
- **Concurrency:** one running job per workspace, checked synchronously inside `start()` so two
  concurrent requests cannot both start one. At most 10 lab starts per workspace per rolling
  hour (429).
- **Identity:** the definition hash is the id. Repeating an identical request returns the
  existing run. An identical run that ended `failed` or `cancelled` is never overwritten (409).
- **Responsiveness:** in-memory runs resolve only microtasks, so the runner yields to the event
  loop every 50 requests. Measured: API reads took 85–124 ms during a 5,000 × 3 × 4 run, against
  12–21 ms when idle.
- **Restarts:** jobs live in memory. At startup every `running` row is marked `failed` ("server
  restarted… not resumed"); runs are never resumed silently.

**Alternatives rejected.** A separate worker process or queue: more moving parts than a
single-instance prototype needs (ADR-031). Running CLI-sized experiments from the API: memory
(≈ 2 GB per 100k arm) and fairness. Those stay CLI-only.

## ADR-044 Security pass tooling and the B3 breaker finding (2026-12-10, accepted)

**Secret scanning without a new dependency.** `npm run security:scan` (`scripts/security-scan.ts`)
scans tracked files, untracked-but-not-ignored files and the `.next` build output for:

- live-key shapes, real-shaped RailIQ test keys, private-key blocks, AWS keys and credentialed
  URLs;
- the exact values of the secrets in `.env.local`.

The local Supabase default URL is allow-listed. Deliberate fake fixtures in tests carry an
inline `security-scan: allow-fixture` marker, so every exception is visible in review. This
replaces the "add gitleaks" note in SECURITY.md. The rules are fewer than gitleaks has, but there
is no new supply-chain dependency (rule 11).

**B3 (regional degradation) breaker finding.** The pre-registered B3 experiment showed that the
breaker never opens for a UK-only PSP A degradation at prototype volumes: the regional window
never reaches 30 requests in 60 s. **Decision: keep the V1 breaker configuration and record this
as a known limitation.** The breaker is not re-tuned after seeing the result. A change of scope,
minimum volume or window would be a new, versioned breaker config, evaluated by a new
experiment. That is candidate work for M10 alongside drift and adaptive routing.

## ADR-045 Public demo deployment: one Heroku dyno, Supabase Postgres, restricted roles (2026-12-10, accepted)

**Context.** The server keeps the simulated world, breakers, background worker and lab jobs in
process memory (ADR-031, ADR-040, ADR-043), so it needs one long-running Node process, not
serverless functions. Sign-in has no passwords (ADR-034), so on a shared public site every
visitor could otherwise act as admin. Per-visitor workspaces (SEC-05) are planned work.

**Decision.**

- **Hosting:** one Heroku web dyno, built with the standard Node.js buildpack (`Procfile`,
  `heroku-postbuild`), so the app can be created and connected to GitHub from the dashboard. The
  `Dockerfile` builds an equivalent image for other hosts. The database is Supabase Postgres
  through its session pooler (TLS, prepared statements supported). DigitalOcean App Platform was
  considered first and dropped at the owner's preference; either fits the one-instance model.
- **`RAILIQ_DEPLOYMENT=public_demo`** is an explicit mode. Only in this mode may `DATABASE_URL`
  point to a non-local host, and then only with `sslmode=require` (or stricter). Every server
  secret must be set, and `RAILIQ_PUBLIC_ORIGIN` (the site's https origin) is required: behind
  the hosting proxy the server can't infer its public origin, and cookie-authenticated
  mutations must come from it. Session cookies get the `Secure` attribute. Local development is
  unchanged and still refuses remote databases.
- **Restricted permissions in public demo mode:** every role keeps `read`, `export` and
  `simulate`. `draft_policy`, `activate_policy`, `run_experiment`, `control_simulation` and
  `run_recovery` are refused by the server and shown as disabled with a note in the UI. No
  visitor can change what another visitor sees, apart from adding simulated payments.
- **Simulated payments are rate-limited** in public demo mode: 20 per client address per 10 minutes
  and 1,000 per day for the whole site, in memory (one instance). Excess requests get `429`. The
  client address is the LAST `X-Forwarded-For` entry, the one the router appends; earlier
  entries come from the client and could be forged.
- **Data:** the hosted database is loaded from a curated copy of the local dev database:
  reference experiments only (no lab or test runs), no API keys, no audit entries. Produced by
  `scripts/publish-db.sh`, which the owner runs with the target URL in their own shell.
- **Model files** are regenerated at build time by the seeded, deterministic `bootstrap` and
  `train` steps. The build checks their SHA-256 against `deploy/model.sha256`.

**Consequences.** One instance means a restart drops in-memory state (breaker history, running
jobs), as locally. The site is a shared world: visitors' simulated payments appear for
everyone. Real authentication and isolated workspaces remain M14.

**Alternatives rejected.** Vercel: stateful in-process runtime and long jobs don't fit
short-lived functions. Everyone-as-admin with a nightly reset: one visitor's outage would affect
everyone until the reset.
