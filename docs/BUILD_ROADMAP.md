# RailIQ — Build Roadmap and Milestone Gates

Source: [spec](spec/MASTER_SPEC.md) §25, §29. The five-week plan (75–120 h) is a planning
estimate, not a guarantee. Each milestone stops at its gate for product-owner review. If the
schedule slips, publish scoped V1 and keep remaining milestones explicit — never cut financial safety.

| #   | Milestone                                                                                                                                                                                                                 | Spec days   | Release | Gate (acceptance)                                                                                                                                                                           | Status                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| M1  | Foundations + first vertical slice: docs, setup, synthetic world, generator, adapter contract, PSP A, recorder, CLI demo                                                                                                  | 1–5, part 7 | V1      | Synthetic payment generated reproducibly, submitted to an independent simulated processor, outcome observed and recorded accurately incl. timeout after authorization; all slice tests pass | Done (committed 105edb7)                        |
| M2  | PSP B & C through the shared contract suite; signed provider event outbox with duplication/reordering; scenario library (outage, partial degradation, latency, drift, fee change, correlated outage); simulator QA report | 6–7         | V1      | Week-1 gate: three independent providers reproduce seeded outcomes incl. lost response; router has no access to hidden model                                                                | Done                                            |
| M3  | Next.js app skeleton + local Postgres (Supabase CLI) migrations; canonical payment state machine; `/api/v1/payments` create/get/attempts/capture/cancel; merchant-API idempotency; test API keys; correlation IDs         | 8–9         | V1      | API creates, authorizes, retrieves, captures and traces a synthetic payment; rejects invalid input/transitions; unresolved status returned correctly                                        | Done (committed 647aee1)                        |
| M4  | Capability registry + exclusions; pricing/FX engine (versioned); bootstrap observations; hierarchical smoothed estimator                                                                                                  | 10–12       | V1      | UK MC scored per eligible provider without executing all; sparse fallback deterministic; no-route and ineligible cases tested                                                               | Done (committed ea79af2)                        |
| M5  | Five strategies + latency demo objective; decision logs; policies (versions); retry policy; three-layer idempotency; concurrency and crash recovery; unresolved queue                                                     | 13–14       | V1      | Week-2 gate: payment routes intelligently, records evidence, survives safe failure cases; no alternate auth after lost response                                                             | Done (committed 3d1dd43)                        |
| M6  | Health metrics + circuit breakers; webhook/event ingestion, dedupe, stale-event protection, replay/dead-letter                                                                                                            | 15–16       | V1      | Breaker opens only on appropriate signals; recovery; idempotent replay; all-route failure returns non-executed status                                                                       | Done (committed 4d03acd)                        |
| M7  | Central metric definitions + analytics; overview; transaction explorer + traces; policy, processor, simulator screens; Playwright                                                                                         | 17–20       | V1      | Every screen on the same API; drill-downs reconcile; no hardcoded KPIs                                                                                                                      | M7b done — awaiting review                      |
| M8  | Experiment lab + CLI runner + reference runs with manifests; security/QA; release docs; tag v1                                                                                                                            | 21          | V1      | Week-3 gate: publishable V1 with actual reproducible results, if tests pass                                                                                                                 | Complete: M8a `1823e84`, M8b + local tag v1.0.0 |
| M9  | Point-in-time ML data; logistic regression (scikit-learn); calibration/evaluation; TS inference + parity tests; model governance                                                                                          | 22–25       | V2      | No leakage; calibrated; parity tested; results reported even without uplift                                                                                                                 | Planned                                         |
| M10 | Controlled exploration (epsilon-greedy); drift scenarios; economic comparison + model report                                                                                                                              | 26–28       | V2      | Week-4 gate: adaptation evaluated vs baselines incl. negative cases                                                                                                                         | Planned                                         |
| M11 | Stripe sandbox adapter (PaymentIntents, test keys only, owner-authorized); lifecycle/webhook tests                                                                                                                        | 29–30       | V2      | Contract suite passes against sandbox; live mode rejected                                                                                                                                   | Planned (needs owner setup)                     |
| M12 | Fee/settlement reconciliation; exceptions lifecycle                                                                                                                                                                       | 31          | V2      | Exceptions generated and matched from independent data                                                                                                                                      | Planned                                         |
| M13 | Typed analytics tools; Copilot UI + evaluation fixtures; no-key guided mode                                                                                                                                               | 32–33       | V2      | Cites tool outputs, no invented metrics, no mutations, fails safely                                                                                                                         | Planned                                         |
| M14 | Final security, deployment (Vercel/Supabase, owner-approved), browser QA; case study, video, recruiter package; tag v2                                                                                                    | 34–35       | V2      | Week-5 gate: release only verified capabilities                                                                                                                                             | Planned                                         |
| V3  | Contextual bandit; advanced policy experiments; multi-merchant admin; APMs (bank transfer, mobile money, stablecoins); risk/chargeback economics; interchange-plus and contracts; scaling research                        | —           | V3      | Prerequisites + tests specified before work starts                                                                                                                                          | Backlog                                         |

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

## M7 plan (approved 2026-12-09 as drafted)

Goal (spec §17, §20–21, §22 roles; days 17–20): the first **product UI**. Every screen reads
the same records and API contracts as the engine. Every KPI is computed from stored payments,
attempts and decisions by one central metrics module. Simulation controls change real engine
behaviour. Nothing on screen is hardcoded or scripted.

Proposed as **two review gates**, because M7 is the largest milestone so far:

- **M7a — measure and explain:** metrics, data population, sessions/roles, Overview,
  Transactions + trace detail.
- **M7b — operate:** Processors (with simulation controls), Routing policy builder, Analytics,
  Payment simulator + decision lab, Playwright suite.

**1. Central metric definitions** (ANA-01, ANA-02, IDEM-06)

- `lib/analytics/definitions.ts`: one registry entry per metric. Each entry records:
  - id and label;
  - numerator and denominator in words;
  - unit (count, value or rate), and whether the unit of counting is payments or attempts;
  - finalization rule;
  - notes.
- Payments are counted by canonical payment id, processor statistics by attempt id.
- `lib/analytics/compute.ts`: pure functions over a typed **fact set**. Each fact is one payment
  with its attempts, decision summary and fees, loaded by one filtered store query. The UI,
  exports and (later) experiments and Copilot all call the same functions, so a KPI and its
  drill-down list come from the same rows and cannot disagree.
- Spec §17 metrics in M7:
  - **Volume:** requests (all incoming, with no-route, eligibility and health failures shown
    separately); attempted, authorized and captured volume; capture rate.
  - **Authorization rates:**
    - first-attempt authorization, with both the first-attempt and the request denominator;
    - eventual authorization;
    - attempt approval by processor.
  - **Retries and duplicates:** retry recovery (count and recovered volume, labelled "not
    guaranteed incremental"); duplicate authorizations (attempted / prevented / actual).
  - **Pending:** unresolved operations with age.
  - **Fees:** estimated fees, effective fee rate in a reporting currency via the stored FX
    snapshot, and fee variance (actual minus estimated where actual fees exist).
  - **Health:** P50/P95/P99 latency (processor response and overall completion); timeouts,
    technical error rate and breaker state.
  - **Contribution:** merchant contribution = captured × margin − fees. Modeled losses are not
    supported and are labelled as such.
- **Not computed in M7:** incremental contribution vs baseline and the north-star metric. They
  need a comparable counterfactual, which comes from M8 experiments. The UI shows "available
  after experiments", never a number.
- Filters: period (UTC, with display timezone), PSP/account, issuer country/region, network,
  funding type, currency, amount range, strategy/policy version, final status, failure reason,
  run.

**2. Realistic data in the dev database** (needed for any screen to mean something)

- Migration 5: a `runs` table (id, label, kind `live|populate|experiment`, scenario, seed,
  versions, created_at), plus nullable `payments.run_id` that the API sets to the "live" run.
  M8 reuses this for experiment isolation.
- `npm run populate -- --payments 20000 --scenario psp_a_outage --seed 42`:
  - runs the **real payment service in-process** against Postgres, on a virtual clock spread
    over a chosen period;
  - captures a configurable share of authorizations and lets recovery and webhooks complete;
  - tags everything with a new run id;
  - is reproducible from its manifest, and `npm run reset` stays file-only.

**3. Sessions and roles** (SEC-04)

- Local demo sign-in on `/login`: pick one of three seeded synthetic users (viewer, analyst,
  admin). There are no passwords, because this is local only. Real authentication arrives with
  deployment (M14).
- Session: an HMAC-signed, httpOnly, SameSite=Strict cookie (8 h expiry; `RAILIQ_SESSION_SECRET`
  generated by db:seed). Mutations also check `Origin` (CSRF).
- Authorization is checked **server-side on every action**:
  - viewer reads;
  - analyst adds simulations and policy drafts;
  - admin adds activation/rollback, processor simulation controls and recovery.
- Tests call the API directly with each role, so the checks are proven without the UI.
- Per-visitor isolated workspaces (SEC-05) stay in M14 with the public deployment. The session
  already carries merchant + environment scope.

**4. Read API for the UI** (API-05, ROUTE-04)

- New endpoints, authenticated by API key **or** session, scoped, paginated and documented in
  OpenAPI:
  - `GET /payments` with filters and cursor pagination, plus CSV export;
  - `GET /payments/{id}/trace` with attempts, decisions, events, provider events, operations and
    fees;
  - `GET /analytics/summary` and `GET /analytics/breakdown?by=…`;
  - `GET /processors`: capabilities, pricing version, health snapshot, breaker transitions;
  - `GET /policies`, plus policy draft/activate/rollback;
  - `GET /runs`.
- The UI uses these endpoints from server components and route handlers only. It has no direct
  database access and no secrets in the browser.

**5. Design system** (UI-01)

- Spec palette: navy #101923 sidebar, teal #0D9488 / #43D6B5, slate #64748B, canvas #F5F7FA.
  Inter or the system font stack, so no font download is needed. Monospace for ids.
- Plain CSS modules and a small component set: KPI tile, data table, filter bar, badge, empty /
  loading / error / pending states.
- Charts are hand-written SVG components (line/area, stacked bar, heatmap, histogram, traffic
  share). They are accessible (title, description, table fallback) and need no chart library.
- Every page shows a persistent "Simulation · synthetic data · mock providers" banner plus the
  environment, merchant, run and period selectors. Modeled values carry a "modeled" badge.

**6. Screens**

- **M7a:**
  1. **Overview:**
     - KPI tiles that drill down to Transactions with the same filters;
     - time series, traffic share, regional breakdown and processor health strip;
     - an ROI calculator with the spec defaults, editable and labelled modeled. It reproduces
       the spec example ($542,000/month) in a unit test and avoids double counting.
  2. **Transactions:**
     - a list with filters, search, pagination and CSV export;
     - a detail page: canonical amount and status, credential metadata (no sensitive fields),
       the selected and alternative routes with exclusions and score breakdown, the
       policy/model/pricing versions, and the event timeline with **actual** timings;
     - first-attempt failure vs recovery shown distinctly; provider references, sanitized
       webhook events, estimated vs actual fees, and the pending next action.
- **M7b:** 3. **Processors:**
  - capabilities, pricing version, traffic share, observed approval, latency and error
    rates;
  - live breaker state and incident log (`circuit_breaker_events`);
  - admin-only simulation controls (outage, degradation, latency, clear) that call the
    existing scenario endpoint. Drift and fee-change controls are marked unavailable: fee
    change needs a new pricing version, which comes in M8.
  4. **Routing policies:**
     - versions, active vs draft, create a draft with validation, preview of candidate scores
       for a sample payment;
     - admin activation and rollback with audit;
     - mandatory eligibility and health rules shown as locked.
  5. **Analytics:**
     - authorization heatmap (country × processor) with sample sizes and Wilson intervals;
     - decline reasons, like-for-like processor comparison, fee and FX breakdown, latency
       histogram, period comparison;
     - a standing "correlation, not causation" note.
  6. **Payment simulator and decision lab:**
     - synthetic inputs and a scenario picker (normal, outage, technical failure, insufficient
       funds, fraud, authentication, timeout after approval, unresolved, duplicate, unsupported
       route);
     - submits **through the real API** and shows routes, scores, attempts and timeline, with
       capture/cancel actions;
     - a decision-model playground (p, fee, margin, latency) using the same
       `expectedContribution` function, labelled as assumptions.
  - Sidebar entries for Experiments (M8), Copilot (M13), Developers and Settings appear but are
    marked "not yet available". A minimal Developers page links the OpenAPI document.

**7. Tests**

- **Metrics:** hand-computed fixtures for every definition, including tricky denominators
  (retries, no-route, unknown, partial capture, multi-currency).
- **Reconciliation:** for each KPI, the summary value equals a recomputation from the
  drill-down rows, on both stores.
- **Roles:** every mutating endpoint × every role (server-side). Plus cookie tampering, expiry
  and cross-origin refusal.
- **Read API:** pagination and filter contract; OpenAPI conformance extended.
- **Populate:** reproducible (same seed gives the same summary), with invariants intact.
- **Playwright (M7b):** sign in as each role → overview → drill down → transaction trace;
  simulator payment end to end; admin outage control changes routing; viewer cannot see
  mutations; keyboard navigation and accessible names on core flows.

**8. Out of scope:** Experiment lab (M8); Copilot (M13); public deployment, real
authentication, per-visitor workspaces and quotas (M14); refunds, settlement and
reconciliation screens (V2); incremental contribution figures (M8).

**Decisions for the product owner**

- **A. Gates:** recommended — two gates (M7a measure/explain, M7b operate). Alternative: one
  M7 gate at the end.
- **B. Sign-in:** recommended — local demo sign-in choosing a seeded synthetic role, with signed
  session cookies and server-side checks. Alternative: Supabase Auth (local) now. That means
  more setup and a dependency, and its value only shows once deployed.
- **C. Charts:** recommended — hand-written SVG components, so no new runtime dependency.
  Alternative: a chart library (e.g. Recharts, ~+100 kB).
- **D. Browser tests:** recommended — add `@playwright/test` as a dev dependency and download
  its Chromium build (≈ 150 MB from the Playwright CDN) in M7b. This is a download that needs
  your explicit yes. Alternative: Vitest + Testing Library component tests only, and the spec's
  Playwright requirement stays open.
- **E. Dashboard data:** recommended — `npm run populate` drives about 20,000 payments through
  the real service into the dev database under a run id (migration 5), including the PSP A
  outage window. Alternative: show only payments created through the live API (a nearly empty
  dashboard).

Acceptance gate (M7a): every KPI reconciles with its drill-down on both stores; transaction
trace shows real timings and exclusions; roles enforced server-side; no hardcoded KPIs.
(M7b): simulation controls change real routing (visible in decisions); policy activation is
admin-only and audited; Playwright core flows pass.

## M6 plan (approved 2026-12-09 as drafted)

Goal (spec §14 steps 14–15): RailIQ **notices when a processor is unhealthy and stops sending it
new traffic**, then lets it back in gradually. It also **learns about outcomes from provider
webhooks**, safely: verified, deduplicated, and never allowed to overwrite a later state.
Recovery and event processing run on a schedule instead of only on demand.

**1. Health metrics** (HEALTH-01, HEALTH-03)

- `lib/health/metrics.ts`: rolling windows (default 60 s, bucketed per 5 s) keyed by
  processor account × issuer region, plus an account-wide aggregate. Per scope: submitted
  requests, technical failures, timeouts (unknown outcomes), issuer declines, P50/P95/P99
  latency.
- Error rate = (technical failures + timeouts) / submitted. **Issuer declines, capability
  rejections and customer-action results are never counted as infrastructure failures.**
- Timing: monotonic wall time for live API calls; virtual (simulated) time for simulator runs
  and tests, through the existing `Clock`.
- **Timeout:** a provider response whose simulated latency exceeds `timeout_ms` (default 8 s) is
  treated as not received, so the outcome is `unknown` (verified like any other unknown). This
  makes the existing latency-degradation scenarios produce real timeouts.

**2. Circuit breakers** (HEALTH-02, HEALTH-04)

- `lib/health/breaker.ts`: a pure state machine, closed → open → half-open → closed, with a
  versioned config. Spec defaults: 60 s window, ≥ 30 requests, 5% error threshold, 30 s
  cooldown, 5 consecutive successful probes to close, probe concurrency 1. Hysteresis: a
  half-open failure reopens with a doubled cooldown (capped).
- One breaker per account × region plus one account-wide. A processor is blocked if either is
  open. A regional incident (e.g. PSP A UK degradation) therefore blocks only that region.
- **Gradual restore:** after closing, a deterministic ramp (hash of the payment id) admits
  25% → 50% → 100% of eligible traffic over three windows. Any failure during the ramp reopens.
- Routing: the existing `healthAllows` gate makes a blocked processor an exclusion
  (`health_blocked`, with breaker state and scope recorded in the decision). Half-open probes
  are marked `health_probe` in the decision. The retry alternative must also be healthy.
- **Breakers never block** verification, status lookups, capture/cancel of existing
  authorizations, or webhook processing.
- **All routes blocked:** no attempt is made. The payment ends `failed` with
  `failure_reason: no_healthy_route` and HTTP **503**, retryable. A payment that failed without
  any attempt no longer blocks a new payment for the same `order_id` (decision A).
- Persistence: append-only `circuit_breaker_events` (every transition with its window counts)
  and `health_windows` (per-minute aggregates for analytics in M7). Breaker state lives in the
  server process; on restart it starts closed and rebuilds from new traffic. This single-instance
  limitation is documented.

**3. Webhook ingestion** (EVT-01, EVT-02)

- `POST /api/v1/webhooks/providers/{provider}`, authenticated by the provider's signature, not
  an API key. It verifies the existing HMAC over the raw body (with replay-window check)
  against a synthetic signing secret (`RAILIQ_SIM_WEBHOOK_SECRET`, generated by `db:seed`; not a
  real credential).
- Durable receipt first: insert into `provider_events`, unique on (provider, event_id), with the
  payload stored redacted, then acknowledge `200`. A duplicate delivery gets `200` and is counted,
  but not reapplied. A bad signature gets `401` and is stored only as a counted rejection, without
  the body.
- Processing (`lib/events/apply.ts`, pure decision + store transition):
  - Match by provider operation key or reference to the attempt; events for a non-active
    attempt update that attempt only.
  - **Stale protection:** the per-reference `sequence` must be newer than the last applied one,
    and the implied state must move forward (e.g. `authorization.failed` can never overwrite
    authorized or captured).
  - Conflicting evidence → `conflict` status + provider status lookup to decide.
  - Allowed transitions: unknown/authorizing → authorized | failed | requires_action;
    capture_pending → captured; cancel_pending → cancelled. Each is applied via CAS with event
    source `provider_webhook`, and resolves any matching unresolved-queue item.
  - Processing status: received → applied | ignored_duplicate | ignored_stale | conflict |
    failed. Temporary errors are retried with backoff; after 5 failures → `dead_lettered`.
- Local simulation: the simulator's delivery channel (delays, duplicates, reordering, drops) is
  pumped through **the same HTTP handler** in-process. Tests call the route directly.

**4. Scheduler, replay and tooling** (EVT-03, IDEM-04 follow-up)

- An in-process worker in the server (default every 5 s, configurable, off in tests, which call
  `tick()`): delivers due simulated webhooks, processes received events, runs `recover()`, and
  advances breaker timers.
- CLIs: `npm run events -- list|dead|replay --id` (replay re-runs processing of a stored event,
  idempotently) and `npm run health` (breaker states, window metrics, recent transitions).
- Simulation-only controls (admin token): start/stop a scenario window on the running server
  (`psp_a_outage`, `psp_a_uk_degradation`, `correlated_outage`, latency degradation).

**5. Outage demonstration from real records** (spec §14 demo; decision D)

- `npm run demo:outage` drives the real payment service + in-memory store in virtual time
  through `psp_a_outage`, for three arms: static_primary (no failover), static_failover (no
  breaker), and expected_contribution + breaker.
- It reports traffic share per minute from actual decisions, detection time, time to full
  recovery, payments affected, unknowns created and recovered, and errors. The output goes to
  `docs/reports/OUTAGE_DEMO_M6.md` with the scenario version and seed.
- Numbers are whatever the run produces. Nothing is hard-coded (the spec's 60/25/15 split is
  illustrative only). This is a single scripted comparison, not the M8 experiment framework.

**6. Database** — migration 4: `provider_events`, `circuit_breaker_events`, `health_windows`; the
`order_id` uniqueness change for non-executed failures; event source `provider_webhook`; RLS on
all new tables.

**7. Tests** (memory + Postgres where applicable)

- **Breaker unit:** below-minimum sample never opens; threshold edge (exactly 5%); issuer-decline
  storm never opens; cooldown → half-open; probe concurrency; probe failure reopens with longer
  cooldown; 5 successes close; ramp fractions; regional vs account-wide scope.
- **Health:** percentile math; timeout classification; window expiry.
- **Routing:** an open breaker excludes `health_blocked` with evidence; retry skips an unhealthy
  alternative; all routes blocked → 503 non-executed, no attempt, order reusable; verification
  and capture still work while open.
- **Webhooks:** valid / tampered / stale-timestamp signature; duplicate delivery applied once;
  out-of-order (captured then delayed authorized/failed) ignored as stale;
  `authorization.failed` never overwrites captured; webhook resolves an unknown before the queue
  does; conflict → status lookup; dead letter after 5 failures and replay; cross-provider
  spoofing rejected.
- **Scenarios:** PSP A outage → A's breaker opens within the window, traffic moves to B/C,
  probes, ramped return; correlated outage → 503s with no attempts; UK-only degradation → only
  the EU-region breaker opens; a sudden load spike of successes never opens.
- **Live smoke (extended):** start an outage, observe `health_blocked` decisions, stop it,
  observe recovery; webhook-driven resolution of a lost response.

**8. Out of scope:** dashboard and processor screens (M7), experiment framework and statistics
(M8), public status feeds (optional context, not planned), multi-instance shared breaker state
(V2 hosting), refund/settlement events (V2).

**Decisions for the product owner**

- **A. All routes unhealthy:** recommended — payment `failed` (`no_healthy_route`, 503,
  retryable) with the order reusable. Alternative: 422 terminal like no-eligible-route (the
  merchant would need a new order id).
- **B. Late responses:** recommended — treat a simulated latency over 8 s as a timeout →
  `unknown`. Alternative: latency only affects metrics, never outcomes.
- **C. Scheduling:** recommended — an in-process worker every 5 s in the server, with CLIs kept.
  Alternative: CLI/manual triggers only.
- **D. Outage demo:** recommended — include the scripted three-arm outage comparison in M6.
  Alternative: defer all comparisons to M8.

Acceptance gate: breakers open only on appropriate signals and recover gradually; webhook
verification and deduplication work; a delayed failure cannot corrupt confirmed state; replay
is idempotent; all-route failure returns a non-executed status — on both stores, plus the
live smoke run.

## M5 plan (approved 2026-12-09 as drafted)

Goal (spec §11 step 11, §12, §13): payments **route intelligently and safely**. RailIQ picks a
processor with a versioned policy's strategy, records why, makes at most one safe retry after a
confirmed failure, and never creates a second authorization after an uncertain outcome. Crashes
mid-operation are recoverable. This is the week-2 gate.

**1. Strategies** (ROUTE-01…03)

- `lib/routing/strategies.ts`: pure functions over M4's evaluated candidates.
  - `static_primary` (no failover): the merchant's preference order.
  - `static_failover` (control): the same, plus the shared retry rules.
  - `round_robin`: a seeded hash of the payment id over the eligible set. This is stateless, safe
    under concurrency, reproducible, and gives a propensity of exactly 1/k.
  - `least_cost`: lowest estimated success fee. Fees in different currencies are compared in
    USD-equivalent via the FX snapshot.
  - `highest_approval`: highest predicted approval.
  - `lowest_latency` (demo objective): lowest predicted median latency. A small latency estimator
    learns p50 per PSP and region from observations, with the same hierarchical fallback.
  - `expected_contribution` (flagship): the M4 formula.
- One deterministic tie-break chain (ROUTING_ENGINE §5): higher contribution → higher
  probability → lower fee → merchant preference → provider id. The decision records which rule
  broke the tie.
- No arbitrary weighted sums: each strategy optimizes one stated objective.
- If the model is missing or can't be loaded, every candidate uses the documented no-history
  probability, and evidence says so.

**2. Policies** (ROUTE-04, ROUTE-05 back end; the admin UI is M7)

- `routing_policies` table with draft/active/archived versions. Fields: objective/strategy,
  margin, allowed PSPs, country/network/amount restrictions and retry budget (0 or 1 in V1).
  A partial unique index allows at most one active policy per merchant and environment.
- Activating a policy archives the previous one in a single transaction and writes an audit log
  entry. Rollback means activating a new version copied from an old one, so history is never
  edited.
- Validation rejects policies that try to disable mandatory rules, name unknown PSPs, have
  empty allow-lists, or set a retry budget above 1.
- Every decision stores the policy version it resolved at request start. CLI:
  `npm run policy -- list | create | activate | rollback`.

**3. Conservative retry / failover** (RETRY-02, RETRY-03)

- The decision table in ROUTING_ENGINE §7 is coded as a pure `retryDecision(attempt, context)`
  that returns `stop | retry_alternative | customer_action | verify_original`, with a reason.
- At most one extra attempt, and only when all of these hold:
  - a definitive failure with no authorization;
  - a permitted reason (technical failure or processor unavailable);
  - an eligible alternative that wasn't already tried;
  - a compatible credential;
  - remaining retry budget;
  - no mandatory restriction.
- The retry re-runs eligibility and scoring without the failed processor. The decision is
  marked `attempt_context: retry` and records its own candidates and propensity. Retry
  economics count only the incremental opportunity: the first attempt's fee is sunk and not
  counted again.
- State machine: a new `retry_route_selected` event (authorizing → authorizing) switches the
  active attempt. The payment only reaches `failed` when no retry is allowed.
- An `unknown` outcome is verified on the original provider (status lookup with bounded
  polling and backoff) and never fails over. A confirmed "not authorized" can then use the
  retry rules; still unresolved means the payment stays `unknown` and joins the unresolved queue.
- **Authentication:** `POST /payments/{id}/authentication` resumes a `requires_action` payment
  on the same provider. It completes the simulated challenge and authorizes with the same
  attempt, and it is idempotent. No retry is allowed after `authentication_failed`.

**4. Crash recovery and the unresolved queue** (IDEM-03, IDEM-04)

- Operations gain `lease_owner` and `lease_expires_at`. The request handler takes the lease
  before any provider call and refreshes it at each persisted step.
- Fault-injection hooks in the handler (test-only) crash at three points: before send, after
  send but before the response is recorded, and after state is persisted. Recovery proves each
  case:
  - **Before send:** the intent exists and the provider has nothing, so recovery verifies the
    provider has no record, then marks the attempt `rejected_not_executed` or resumes it.
  - **After send:** a status lookup with the stable provider key adopts the provider's real
    result.
  - **After persist:** recovery only finishes the operation record.
- `unresolved_operations` queue table holds a reason, next check time, attempt count and a
  maximum. `npm run recover` processes expired leases and due queue items with bounded backoff;
  items that run out of attempts stay unresolved for manual review.
- Idempotent replays of a recovered operation return the final result.

**5. Duplicate-authorization accounting** (IDEM-06)

- Counters kept apart, never merged into revenue:
  - **attempted:** replays, concurrent duplicates, and retries blocked by the unknown rule;
  - **prevented:** duplicates stopped by idempotency or constraints;
  - **actual:** a reconciliation query asserting more than one authorized attempt per payment or
    order is impossible; expected 0.
- Exposed via `npm run report:duplicates`, and in the dashboard from M7.

**Tests:**

- Every strategy's ranking on fixed candidate sets, including the spec fixture (B wins on
  contribution, C on cost, B on approval). Each tie-break level. Round-robin balance and
  reproducibility. Missing model. Sparse data.
- Policy validation, activation, a single active policy, rollback retaining old decisions, and a
  decision pinned to its version when activation happens mid-flight.
- The whole retry table. One retry at most. A technical failure on A followed by approval on B
  gives 1 payment, 2 attempts and 1 authorization. A lost response after A authorized never
  calls B. Not-found stays unknown.
- Authentication success, failure and replay. The three crash points plus recovery. Concurrent
  duplicate creates yield one logical operation. Expired-lease takeover. Queue backoff limits.
- All of the above on memory and Postgres, plus an extended live smoke run with forced failover
  and a lost-response case.

**Out of scope:**

- Health signals and circuit breakers that feed the `healthAllows` hook (M6).
- Webhook ingestion as a resolution source (M6).
- Running all strategies as experiment arms over the 100k dataset (M8).
- Policy admin UI, preview and the decision lab (M7).

**Owner decisions needed:**

- (a) **Default active policy after M5:** `expected_contribution` with a retry budget of 1
  (recommended, and what the gate asks for), or keep static preference active until M8 has
  experiment evidence.
- (b) **Round robin:** a stateless hash of the payment id (recommended), or a shared counter in
  the database (strict rotation, but a write hotspot and harder to reproduce).
- (c) **Recovery runner:** an on-demand `npm run recover` CLI that tests and the smoke run call
  (recommended; scheduling comes with M6 operations), or a background timer inside the Next.js
  server.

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

## M8 plan (approved 2026-12-10 as drafted)

Spec §18 (experiment lab), §21 screen 6, §22–23 (security, release gate), §25 day 21, §27.
Goal: **actual, reproducible strategy comparisons** with uncertainty and negative results kept,
then a release-ready V1. Proposed as two gates, like M7.

### What exists and what is missing

- **Reusable:** populate already drives the real service on a virtual clock with per-run
  isolation, the scenario library already has outages, degradation, latency, capacity and
  drift, pricing agreements are time-versioned, and the metric functions exist.
- **Gap 1, common outcomes:** hidden outcome draws are keyed by `payment_id`, which is random,
  so two arms would face **different** potential outcomes. A fair comparison needs every arm to
  meet the same issuer, network and processor outcomes for the same request (common random
  numbers).
- **Gap 2, speed:** populate through Postgres took 522.8 s for 20,000 payments. Five arms ×
  several seeds × 100k cannot run that way.

### M8a — experiment engine, CLI, reference results (gate 1)

1. **Outcome key, hidden side only.** The experiment runner binds each payment to its
   population request id (`req_…`), the same way M7b binds scenarios. The hidden world keys its
   draws on that id. The router never sees it. Unbound payments keep today's keying, so M1–M7
   reproducibility is unchanged. Test: the same request gets the same potential outcome under
   every arm, and the router's inputs contain no hidden field.
2. **Arm runner.** Each arm gets a fresh in-memory store, its own breaker, round-robin and health
   state, and the same population, scenario, pricing, virtual clock and seed. It runs the real
   `PaymentService`: routing, retry, recovery, webhooks, captures. Arms run one after another;
   no draw depends on execution order.
3. **Experiment definition** (versioned, hashed). It fixes:
   - population (dataset id + hash, size, slice), seeds, scenario;
   - pricing book version (optionally a timed change), arms (strategy + retry + breaker
     on/off), margin;
   - software version (git commit), model version.
4. **Results:** per arm, the central metrics:
   - first and eventual authorization, captured volume, fees;
   - contribution per 1,000 requests, latency P50/P95;
   - unknown and pending outcomes, duplicate indicators.
5. **Comparisons:** paired difference against the baseline arm on the same seed. Across seeds:
   mean, 95% t-interval and the per-seed values. With one seed, no interval is claimed. The
   method is written into every manifest.
6. **Storage (migration 7):**
   - `experiments` (definition, hash, status, manifest), `experiment_arms` (summary metrics) and
     `experiment_results` (paired differences);
   - runs of kind `experiment` (already allowed) link them;
   - per-payment rows stay in memory; optional export of one arm's payments to CSV for audit;
   - append-only after completion, like runs.
7. **CLI:** `npm run experiment -- --scenario baseline --seeds 1,2,3 --size 100000`. It prints the
   manifest and writes `docs/reports/experiments/<id>.md` plus JSON and CSV.
8. **Scenarios in M8 (spec A–F):**

   | Spec | Experiment                                                                                                           | M8 coverage                                                                                                      |
   | ---- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
   | A    | static (failover), round robin, least cost, highest approval, expected contribution; no-failover baseline separately | Full                                                                                                             |
   | B    | outage: no failover vs failover vs failover + breaker; regional and all-provider incidents                           | Full (existing scenarios + breaker on/off arm)                                                                   |
   | C    | pricing change: fee increase / FX surcharge mid-run, new pricing version                                             | Full (time-versioned agreement)                                                                                  |
   | D    | drift: frozen estimates vs adaptive exploration                                                                      | **Frozen arm only.** Adaptive and exploration arrive in M10; the drift result is reported as "no adaptation yet" |
   | E    | retry: none vs safe retry vs naive comparator                                                                        | Full. The naive retry exists **only inside the experiment runner**, never reachable from the API                 |
   | F    | sparse markets: raw averages vs smoothed hierarchy vs ML                                                             | Raw vs smoothed. ML arrives in M9                                                                                |

   The losing cases stay in (identical approval with lower cost, hidden common failure,
   restricted currency, reverse drift), so RailIQ can lose and that is reported.

9. **Reference runs**, committed as reports with manifests. First I measure memory-run
   throughput, then pick sizes. Target: A at 100k × 3 seeds; B, C, E, F at 20k × 3 seeds; D at
   20k × 3 seeds (drift and reverse drift). If 100k is too slow I report the actual size and
   time; nothing is extrapolated.
10. **Gate M8a:**
    - same definition + seed + commit gives identical populations and identical metrics (tested);
    - arms isolated (tested);
    - hidden state unreachable by the router (static boundary + runtime test);
    - arm totals reconcile with the central metrics;
    - every reference run exists with a manifest, including negative results.

### M8b — experiment lab screen, security/QA, release (gate 2)

1. **API:**
   - `POST /experiments` (analyst+, bounded: ≤ 5,000 requests, ≤ 3 seeds, one job per
     workspace, rate-limited);
   - `GET /experiments`, `GET /experiments/{id}` (status, progress, results, manifest);
   - `POST /experiments/{id}/cancel`, plus CSV/JSON downloads.
   - The job runs in the server's background worker. A restart marks running jobs `failed`;
     they are never silently resumed.
2. **Experiments screen:**
   - pick a scenario, size, seeds, arms and pricing; then progress, cancellation, and error and
     empty states;
   - results: a chart and table per arm, paired differences with intervals, the assumptions and
     the manifest;
   - reference runs listed separately and labelled "precomputed, reproducible with this
     command";
   - "authorization uplift" and "contribution uplift" shown separately.
3. **Overview:** incremental contribution and the north-star metric become available, computed
   only from a completed experiment and labelled with its id. They stay "unavailable" when
   there is none.
4. **Simulation controls:** drift and fee-change move from "unavailable" to experiment-only arms.
   Live drift stays off.
5. **Security/QA pass (spec §22–23):**
   - secret scan of the repo and build output, plus `npm audit` and lockfile review;
   - an isolation test sweep (merchant, environment, run, experiment);
   - log redaction check;
   - rate and size limits tested;
   - the production-gaps document.
6. **Playwright:** run a small experiment end to end, cancel one, check viewer refusal, open a
   reference run.
7. **Release docs:** test report with real counts, `docs/LIMITATIONS.md`, release notes, a README
   demo walkthrough and the three-minute demo script (§27, with real numbers only).
8. **Tag:** a local annotated tag `v1.0.0`, only with your go-ahead at the gate. No push and no
   publishing (no remote is configured; anything public needs your explicit authorization).
9. **Gate M8b:** the lab runs real bounded experiments through the API; reference results are
   reproducible from their manifests; all suites pass; the security checklist has evidence; V1
   limitations are written down.

### Decisions for approval

- **A. Two gates** (M8a engine and results; M8b lab, QA and release). Alternative: one gate.
- **B. In-memory arms, results in Postgres.** Alternative: every arm through Postgres
  (≈ 26 s per 1,000 payments today, too slow for 100k × arms × seeds).
- **C. Common random numbers** via a hidden-side request key (outcomes depend on the request,
  not on which arm ran it).
- **D. Scope:** A, B, C and E in full; D frozen-only (adaptive in M10); F raw vs smoothed (ML in
  M9).
- **E. Statistics:** paired differences per seed against a named baseline; mean with a 95%
  t-interval over seeds (3 by default); per-seed values always shown.
- **F. Tag `v1.0.0` locally** at the M8b gate only on your go-ahead; nothing is pushed or
  published.
