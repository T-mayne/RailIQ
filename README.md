# RailIQ

**Every transaction. The optimal route.**
Rail Analysis Labs — Experiment 001.

RailIQ is a research prototype of an intelligent multiprocessor payment orchestration layer:
it decides which eligible payment processor (PSP) should handle each card payment to maximize
expected merchant contribution, handles provider failures safely, and explains its decisions
with evidence.

> **Non-production.** All data is synthetic. PSP A, B and C are fictional simulated processors.
> No real cards, accounts, credentials or funds are used. Nothing here is PCI-certified or
> production-ready. Example figures in the docs are hypothetical unless explicitly labelled as
> measured output of a reproducible run.

## Status

| Milestone | Scope                                                                       | Status               |
| --------- | --------------------------------------------------------------------------- | -------------------- |
| M1        | Docs, project setup, synthetic world, generator, adapter contract, PSP A    | Complete (committed) |
| M2        | PSP B and C, event delivery, scenario library, simulator QA                 | Complete (committed) |
| M3        | Next.js, Postgres migrations, state machine, payments API, idempotency      | Complete (committed) |
| M4        | Eligibility, pricing, approval estimator, decision evidence                 | Complete (committed) |
| M5        | Strategies, policies, one retry, authentication, leases and recovery        | Complete (committed) |
| M6        | Health metrics, circuit breakers, webhook ingestion, scheduler, outage demo | Complete (committed) |
| M7a       | Central metrics, read API, roles, Overview + Transactions console           | Complete (committed) |
| M7b       | Processors, Routing, Analytics, Simulator screens; ops API; Playwright      | Complete (committed) |
| M8a       | Experiment engine, CLI, nine reference experiments A–F                      | Complete (committed) |
| M8b       | Experiment lab screen + API, security/QA pass, V1 release docs              | Complete (committed) |
| M9–M14    | ML, adaptation, Stripe sandbox, reconciliation, Copilot, deploy (V2)        | Planned              |

See [docs/BUILD_ROADMAP.md](docs/BUILD_ROADMAP.md) and
[docs/REQUIREMENTS_TRACEABILITY.md](docs/REQUIREMENTS_TRACEABILITY.md).

## Quick start

Requirements: Node.js ≥ 22 (developed on 24.14), npm. No accounts, API keys or database are
needed for Milestone 1.

```bash
npm install
```

```bash
npm run verify
```

```bash
npm run demo
```

```bash
npm run generate
```

| Script                                                                    | What it does                                                                                                                                          |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run verify`                                                          | Prettier check, ESLint, TypeScript type-check, Vitest, production `tsc` build                                                                         |
| `npm test`                                                                | Unit + integration tests (Vitest)                                                                                                                     |
| `npm run demo`                                                            | Phase 1 demo: normal auth, shared decline, technical failure, lost response, natural batch (`-- --json` for JSON)                                     |
| `npm run generate`                                                        | Seeded 100,000-request NovaCommerce dataset → `data/generated/…/` (CSV + metadata)                                                                    |
| `npm run generate -- --seed 7 --count 10000`                              | Different seed / size                                                                                                                                 |
| `npm run bootstrap`                                                       | M4: 30k October bootstrap observations → `data/generated/bootstrap/` (hashed JSONL + metadata)                                                        |
| `npm run train`                                                           | M4: tune (hold-out log-loss) and train the approval estimator → `model.json`, `tuning.json`                                                           |
| `npm run qa:estimator`                                                    | Evaluator-only: estimates vs hidden November targets → `docs/reports/ESTIMATOR_QA_M4.md`                                                              |
| `npm run score -- --credential cred_000034 --amount 10000 --currency GBP` | M4: eligibility, per-candidate approval evidence, fees and expected contribution for one payment (no provider call)                                   |
| `npm run qa:simulator`                                                    | Evaluator-only simulator QA: 100k × 3 providers, calibration by segment, every library scenario, webhook delivery → `docs/reports/SIMULATOR_QA_M2.md` |
| `npm run generate -- --world v1`                                          | Reproduce the M1 (UTC-profile) dataset; default is world v2 (issuer-local time)                                                                       |
| `npm run reset`                                                           | Delete generated synthetic datasets                                                                                                                   |
| `npm run lint` / `typecheck` / `build` / `format`                         | Individual checks                                                                                                                                     |

There is no database to seed yet: Milestone 1 keeps runtime state in memory by design
(see [DECISIONS.md](docs/DECISIONS.md) ADR-003). From M3 the API persists to a local Supabase
Postgres (ADR-016).

## Local database and API (M3)

Requires [Docker Desktop](https://www.docker.com/products/docker-desktop/) running. If `docker` is
not found, add Docker's CLI to your PATH (e.g. in `~/.zshrc`):
`export PATH="$PATH:/Applications/Docker.app/Contents/Resources/bin"`.

```bash
npm run db:start   # local Supabase (Postgres on 127.0.0.1:54322)
npm run db:reset   # apply supabase/migrations
npm run bootstrap && npm run train   # optional (M4): observations + approval model, loaded by db:seed
npm run db:seed    # synthetic merchant, 45,944 credentials, capability/pricing config (+ observations/model if generated); writes DATABASE_URL and a test key to .env.local
npm run test:db    # full suite on an isolated railiq_test database (never touches dev data)
npm run test:e2e   # Playwright console flows: builds, serves :3200, uses the seeded dev DB
npm run dev        # http://localhost:3000, API under /api/v1
npm run smoke      # (second terminal) end-to-end calls against the running server
npm run policy -- list            # M5: routing policy versions (create / activate / rollback)
npm run recover                   # M5: run recovery once on the running server
npm run report:duplicates         # M5: attempted vs prevented vs actual duplicates
npm run health                    # M6: breaker states + recent transitions (--outage psp_a | --clear: simulation only)
npm run events -- list|dead|replay  # M6: provider webhook events
npm run demo:outage               # M6: scripted PSP A outage, 4 arms -> docs/reports/OUTAGE_DEMO_M6.md
npm run populate                  # M7: 20,000 synthetic payments through the real service (run-tagged)
npm run experiment -- run all      # M8: reference experiments A–F (≈ 20 min), stored + docs/reports/experiments/
# then open http://localhost:3000/login and pick a synthetic role (viewer / analyst / admin)
```

```bash
curl -s -X POST http://localhost:3000/api/v1/payments \
  -H "Authorization: Bearer $RAILIQ_TEST_API_KEY" -H "Idempotency-Key: order_1" \
  -H "Content-Type: application/json" \
  -d '{"order_id":"order_1","amount_minor":10000,"currency":"USD","credential_id":"<cred_ from the seed>"}'
```

## Demo walkthrough (V1, local)

Everything below runs on your machine against synthetic data (see
[docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) for the three-minute version).

1. `npm run db:start && npm run db:reset && npm run db:seed` to start the local database and
   create the synthetic merchant, users and a test key.
2. `npm run populate`: 20,000 synthetic payments through the real API (run-tagged).
3. `npm run experiment -- run all` (≈ 20 min) for the nine pre-registered reference experiments.
   It writes `docs/reports/experiments/` and stores them.
4. `npm run build && npx next start -p 3100`, then open `http://localhost:3100/login` and sign
   in as **analyst**.
5. **Overview:** live metrics from stored payments. "Incremental contribution / 1,000 requests"
   is the north star, taken from reference experiment A and labelled with its id.
6. **Transactions → a payment:** the routing decision trace (candidates, exclusions, estimates,
   versions) and the event timeline.
7. **Processors** (as admin): start a PSP A outage and watch breakers and routing change.
8. **Experiments:** run a lab comparison (≤ 5,000 requests × 3 seeds × 4 arms). Read the paired
   authorization and contribution uplifts with 95% intervals, the caveats and the manifest;
   export CSV/JSON. Open the reference experiments, including the results that go against
   RailIQ (A, B3, D).
9. `npm run experiment -- verify a_baseline` re-runs a stored experiment and checks the results
   are identical.

Known limitations: [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Repository layout

```
lib/          RailIQ orchestration code (router-visible only)
  money/        integer minor units, currency exponents, FX snapshots, HALF_UP rounding
  random/       seeded, order-independent randomness
  payments/     canonical types (Zod), RailIQ-side attempt recorder
  processors/   PaymentProcessor adapter contract
  events/       webhook signature verification
  config/       versioned merchant config, synthetic FX snapshot
simulator/    synthetic world — never imported by lib/
  config/       world/traffic assumptions (versioned)
  generators/   customer, credential and payment-request generator + validation/export
  hidden/       hidden approval model and latent issuer conditions (evaluator-only)
  processor-behaviors/  independent simulated processor implementation
  scenarios/    scenario windows, named library, fault injections
  events/       signed, delayed, duplicated webhook delivery
scripts/      demo, dataset generation, reset
tests/        unit, integration (adapter contract suite), fixtures
docs/         PRD, architecture, specs, ADRs, OpenAPI, traceability, full master spec
```

## Documentation

- [Master specification (verbatim)](docs/spec/MASTER_SPEC.md)
- [PRD](docs/PRD.md) · [Architecture](docs/ARCHITECTURE.md) · [Data dictionary](docs/DATA_DICTIONARY.md)
- [API spec](docs/API_SPEC.md) + [OpenAPI](docs/openapi/openapi.yaml)
- [Simulation spec](docs/SIMULATION_SPEC.md) · [Routing engine](docs/ROUTING_ENGINE.md)
- [Experiment methodology](docs/EXPERIMENT_METHODOLOGY.md) · [Security](docs/SECURITY.md) · [Test plan](docs/TEST_PLAN.md)
- [Build roadmap](docs/BUILD_ROADMAP.md) · [Decisions (ADRs)](docs/DECISIONS.md) · [Traceability](docs/REQUIREMENTS_TRACEABILITY.md)
- [Milestone 1 report](docs/reports/M1_COMPLETION_REPORT.md) · [Milestone 2 report](docs/reports/M2_COMPLETION_REPORT.md) · [Simulator QA](docs/reports/SIMULATOR_QA_M2.md)

## Licence

[MIT](LICENSE). RailIQ is a research prototype on synthetic data. It is not production software, not PCI DSS assessed, and must not process real payments.
