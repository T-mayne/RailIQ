# RailIQ — Build Roadmap and Milestone Gates

Source: [spec](spec/MASTER_SPEC.md) §25, §29. The five-week plan (75–120 h) is a planning
estimate, not a guarantee. Each milestone stops at its gate for product-owner review. If the
schedule slips, publish scoped V1 and keep remaining milestones explicit — never cut financial safety.

| #   | Milestone                                                                                                                                                                                                                 | Spec days   | Release | Gate (acceptance)                                                                                                                                                                           | Status                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| M1  | Foundations + first vertical slice: docs, setup, synthetic world, generator, adapter contract, PSP A, recorder, CLI demo                                                                                                  | 1–5, part 7 | V1      | Synthetic payment generated reproducibly, submitted to an independent simulated processor, outcome observed and recorded accurately incl. timeout after authorization; all slice tests pass | Done (committed 105edb7)    |
| M2  | PSP B & C through the shared contract suite; signed provider event outbox with duplication/reordering; scenario library (outage, partial degradation, latency, drift, fee change, correlated outage); simulator QA report | 6–7         | V1      | Week-1 gate: three independent providers reproduce seeded outcomes incl. lost response; router has no access to hidden model                                                                | Done                        |
| M3  | Next.js app skeleton + local Postgres (Supabase CLI) migrations; canonical payment state machine; `/api/v1/payments` create/get/attempts/capture/cancel; merchant-API idempotency; test API keys; correlation IDs         | 8–9         | V1      | API creates, authorizes, retrieves, captures and traces a synthetic payment; rejects invalid input/transitions; unresolved status returned correctly                                        | **Done — awaiting review**  |
| M4  | Capability registry + exclusions; pricing/FX engine (versioned); bootstrap observations; hierarchical smoothed estimator                                                                                                  | 10–12       | V1      | UK MC scored per eligible provider without executing all; sparse fallback deterministic; no-route and ineligible cases tested                                                               | Next                        |
| M5  | Five strategies + latency demo objective; decision logs; policies (versions); retry policy; three-layer idempotency; concurrency and crash recovery; unresolved queue                                                     | 13–14       | V1      | Week-2 gate: payment routes intelligently, records evidence, survives safe failure cases; no alternate auth after lost response                                                             | Planned                     |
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
