# RailIQ — Architecture

Source: [spec](spec/MASTER_SPEC.md) §03–04, §06, §12–14, §22, §24. Decisions: [DECISIONS.md](DECISIONS.md).

## 1. Shape: a modular monolith

One repository, one deployable app (from M3: Next.js App Router + TypeScript), strict internal
module boundaries. No microservices until a documented need exists (ADR-001).

Target stack: Next.js (UI + `/api/v1` route handlers), Tailwind + shadcn/ui, Recharts, Zod,
PostgreSQL via Supabase (+ Supabase Auth, RLS), Vitest, Playwright, GitHub, Vercel. Python +
scikit-learn only for V2 model training; inference re-implemented in TypeScript with parity
tests. Anthropic/OpenAI tool calling for the V2 Copilot. Stripe sandbox is the only real
external payment integration (V2).

**Milestone 1 reality:** a plain TypeScript library + CLI, in-memory stores, no Next.js yet
(ADR-002, ADR-003). The directory layout already matches the target so nothing moves later.

## 2. Request flow (target)

```
merchant checkout
  -> /api/v1 unified API (auth, validation, idempotency layer 1)
  -> payment state manager (canonical payment, operation intent persisted)
  -> credential metadata + route eligibility (capability registry, mandatory rules)
  -> pricing, approval estimate, health (per eligible candidate)
  -> routing decision (strategy, deterministic tie-break, decision log)
  -> provider adapter (idempotency layer 2: provider operation key)
  -> independent provider state (simulated PSP A/B/C or Stripe sandbox)
  -> response / event handler (normalize, dedupe, validate transition)
  -> canonical payment records (attempts, events, operations)
  -> analytics -> dashboard / experiments / Copilot
```

## 3. Boundaries {#boundaries}

```
            ┌──────────────────────── RailIQ (lib/) ───────────────────────┐
            │ money · types · adapter contract · attempt recorder · router │
            └──────────────▲───────────────────────────────────────────────┘
                           │ PaymentProcessor interface ONLY
            ┌──────────────┴──────────── simulator/ ───────────────────────┐
            │ SimulatedProcessor (own store, idempotency, outbox)          │
            │      │ reads                                                 │
            │ HiddenWorld (latent issuer conditions, true approval model)  │ ← evaluator-only
            └──────────────────────────────────────────────────────────────┘
```

Rules:

- `lib/` never imports `simulator/` (ESLint `no-restricted-imports` + `tests/unit/boundaries.test.ts`).
- The router and future model features see only pre-route information: request fields,
  credential metadata, configured capabilities and pricing, and RailIQ's **own** observed history.
- `simulator/hidden/**` (segment matrix, latent shared conditions, unchosen-route outcomes) is
  readable only by simulated providers and the experiment evaluator.
- Provider-side state lives inside each `SimulatedProcessor` instance; RailIQ learns about it
  only through `authorize` results, `getPaymentStatus` and (M2+) events.
- Simulation, sandbox, historical-training and experiment data are isolated; every record
  carries environment and (where relevant) `run_id` scope.
- From M3, modules touching secrets or the simulator are server-only (`import "server-only"`).

## 4. Key components

| Component                         | Location                                                                                                                        | Milestone  | Notes                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| Money & FX                        | `lib/money/`                                                                                                                    | M1 ✅      | Integer minor units, per-currency exponent, BigInt FX, HALF_UP                                                          |
| Seeded randomness                 | `lib/random/seeded.ts`                                                                                                          | M1 ✅      | sfc32 seeded by FNV-1a/fmix32 hash of (seed, labels) — order-independent                                                |
| Canonical types                   | `lib/payments/types.ts`                                                                                                         | M1 ✅      | Zod schemas; no PAN/CVV/expiry fields exist                                                                             |
| Adapter contract                  | `lib/processors/contract.ts`                                                                                                    | M1 ✅      | authorize / capture / getPaymentStatus / void / refund / getHealth                                                      |
| Attempt recorder                  | `lib/payments/attempt-recorder.ts`                                                                                              | M1 ✅      | Intent-before-call, unknown ≠ failure, verify by stable key                                                             |
| Virtual clock                     | `lib/clock.ts`                                                                                                                  | M1 ✅      | Deterministic time for simulation                                                                                       |
| World config                      | `simulator/config/world.ts`                                                                                                     | M1 ✅      | Versioned traffic assumptions                                                                                           |
| Generator                         | `simulator/generators/population.ts`                                                                                            | M1 ✅      | Customers, credentials, requests, CSV, metadata, validation                                                             |
| Hidden world                      | `simulator/hidden/`                                                                                                             | M1 ✅      | Conditional approval model, latent conditions                                                                           |
| Simulated processor               | `simulator/processor-behaviors/`                                                                                                | M1 ✅      | Independent store, idempotency, lost responses, outbox                                                                  |
| Merchant API v1 (payments)        | `lib/api/payments-api.ts` → `app/api/v1/[...path]/route.ts`                                                                     | M3         | Framework-agnostic handler; idempotency, scope, static route                                                            |
| Payment state machine             | `lib/payments/state-machine.ts`                                                                                                 | M3         | Pure, exhaustively tested; CAS in stores                                                                                |
| Persistence port                  | `lib/store/{types,memory,postgres}.ts`; `supabase/migrations/`                                                                  | M3         | Same test suite for memory and Postgres                                                                                 |
| Server composition root           | `server/runtime.ts` (`server-only`)                                                                                             | M3         | Only runtime wiring of lib/ + simulator/                                                                                |
| PSP B, C                          | `simulator/processor-behaviors/` (same class)                                                                                   | M2 ✅      | All three pass the shared contract suite                                                                                |
| Event delivery                    | `simulator/events/delivery.ts` → `lib/events/signature.ts`                                                                      | M2 ✅ / M6 | Signed, delayed, duplicated, reordered, droppable; ingested by RailIQ since M6                                          |
| Scenario windows + library        | `simulator/scenarios/`                                                                                                          | M2 ✅      | Outage, regional degradation, latency, capacity, correlated, drift                                                      |
| Postgres schema                   | `supabase/migrations/`                                                                                                          | M3         | See [DATA_DICTIONARY.md](DATA_DICTIONARY.md)                                                                            |
| Unified API                       | `app/api/v1/`                                                                                                                   | M3         | See [API_SPEC.md](API_SPEC.md)                                                                                          |
| Capability registry + eligibility | `lib/eligibility/`                                                                                                              | M4 ✅      | Global vs merchant-account layers; reason codes; mandatory rules first                                                  |
| Pricing + contribution            | `lib/pricing/`                                                                                                                  | M4 ✅      | Versioned immutable agreements; per-component HALF_UP; integer E                                                        |
| Approval estimator                | `lib/estimation/`; `scripts/{bootstrap-observations,train-estimator}.ts`                                                        | M4 ✅      | Hierarchical beta-binomial from logged observations only                                                                |
| Routing evaluation / strategies   | `lib/routing/`                                                                                                                  | M4 / M5    | M4: candidate evidence + static selection; M5: strategies. See [ROUTING_ENGINE.md](ROUTING_ENGINE.md)                   |
| Health & breakers                 | `lib/health/{breaker,monitor}.ts`                                                                                               | M6 ✅      | Rolling windows per account×region; `breaker.v1`; multi-region veto; ADR-031                                            |
| Webhook ingestion                 | `lib/events/apply.ts`; `lib/api/payments-api.ts` (`receiveWebhook`)                                                             | M6 ✅      | Durable receipt, dedupe, sequence/forward-only rules, dead letter; ADR-032                                              |
| Background worker                 | `server/runtime.ts` + `instrumentation.ts`                                                                                      | M6 ✅      | Every 5 s: deliver simulated webhooks over HTTP handler, events, recovery, breaker timers; single instance (ADR-033)    |
| Analytics                         | `lib/analytics/{definitions,facts,compute,roi}.ts`                                                                              | M7a ✅     | One fact set for KPIs, breakdowns, lists, CSV (ADR-034)                                                                 |
| Read API + sessions               | `lib/api/{read-api,http}.ts`, `lib/auth/session.ts`                                                                             | M7a ✅     | Server-side roles, signed cookies, Origin check (ADR-035)                                                               |
| Console UI                        | `app/` (Overview, Transactions, trace, Processors, Routing, Analytics, Simulator, Developers), `server/ui-api.ts`               | M7b ✅     | Server components over the same API; client components call it with the session cookie; SVG charts                      |
| Operations API                    | `lib/api/ops-api.ts`, `lib/policies/service.ts`, `simulator/runtime/controls.ts`                                                | M7b ✅     | Simulation-controls port, policy lifecycle, preview, audit (ADR-037–040)                                                |
| Data runs                         | `runs` table, `scripts/populate*.ts`                                                                                            | M7a ✅     | Real-service synthetic traffic, reproducible (ADR-036)                                                                  |
| Experiments                       | `lib/experiments/{definition,stats,catalog}.ts`, `simulator/lab/{runner,traffic}.ts, scripts/{experiment,experiment-report}.ts` | M8a        | In-memory arms on shared request ids (common random numbers), paired seed statistics, stored results (ADR-041, ADR-042) |
| Experiments                       | `lib/experiments`, `scripts/run-experiment`                                                                                     | M8         | See [EXPERIMENT_METHODOLOGY.md](EXPERIMENT_METHODOLOGY.md)                                                              |
| ML                                | `ml/` (Python) + `lib/intelligence` (TS inference)                                                                              | M9         |                                                                                                                         |
| Copilot                           | `lib/copilot`, `app/copilot`                                                                                                    | M13        | Read-only typed tools                                                                                                   |

## 5. Payment lifecycle (target state machine)

```
created -> routing -> authorizing -> authorized | requires_action | unknown | confirmed_failure
requires_action -> (valid authentication) -> authorizing
unknown -> verify -> authorized | confirmed_failure | unknown (stays)
confirmed_failure -> routing (only if retry-eligible) | failed
authorized -> capture_pending -> captured | (capture unresolved/failed)
authorized -> cancelled/voided (when confirmed)
captured -> refund(s) (sum ≤ captured)   [V2: partial capture, settlement, payout]
```

Subsequent capture/void/refund keep **processor/account affinity**. Invalid, stale and
contradictory transitions are rejected. M1 implements the attempt-level subset
(`intent_recorded → authorized | requires_action | confirmed_failure | rejected_not_executed | unknown`, `unknown → verify`).

## 6. Idempotency (three layers)

1. **Merchant API** — unique (merchant, environment, operation, key) + request hash; identical
   replay returns the same logical result; changed payload → 409. (M3)
2. **Adapter** — stable provider operation key per logical operation and account; retries reuse
   it. A Stripe key does not stop an Adyen charge: cross-provider coordination is RailIQ's job.
   (M1 ✅ in simulator; RailIQ store rejects duplicate operation keys)
3. **Database/state** — unique scoped constraints, compare-and-set transitions, operation
   leases with exclusive takeover after expiry (M3/M5 ✅). `recover()` finishes crashed
   operations from durable state (resending only with the same provider operation key) and
   works the `unresolved_operations` queue with bounded backoff; exhausted items wait for
   manual review (ADR-029). In local simulation, recovery runs inside the server process
   because the simulated providers live there (`POST /api/internal/recover`).

Persist intent in a short transaction → release → call provider → persist result + event
atomically. No DB transaction is held open during network I/O. No exactly-once promise across
providers; unresolved operations go to an explicit queue.

## 7. Environments

| Environment  | Data                             | Providers           | Notes                               |
| ------------ | -------------------------------- | ------------------- | ----------------------------------- |
| `simulation` | Synthetic                        | Simulated A/B/C     | Default; no secrets                 |
| `sandbox`    | Stripe test-mode records         | Stripe sandbox (V2) | Test keys only; `sk_live_` rejected |
| `test`       | Fixtures                         | Simulated           | CI, isolated DB                     |
| `demo`       | Synthetic, per-visitor workspace | Simulated           | Rate/size/spend limits              |

## 8. Hosting (target, V1/V2)

Vercel (Next.js), Supabase (Postgres/Auth), server-only secrets, GitHub CI. Large 100k
experiments run locally via deterministic CLI and publish manifests; live demos use small
bounded runs with persisted job state. No account creation or deployment without owner approval.
