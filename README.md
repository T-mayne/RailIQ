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

| Milestone | Scope                                                                         | Status                         |
| --------- | ----------------------------------------------------------------------------- | ------------------------------ |
| **M1**    | Docs, project setup, synthetic world, generator, adapter contract, PSP A      | **Complete — awaiting review** |
| M2        | PSP B and C, event delivery, scenario library, simulator QA                   | Next                           |
| M3–M8     | API, persistence, eligibility, pricing, routing, health, UI, experiments (V1) | Planned                        |
| M9–M14    | ML, adaptation, Stripe sandbox, reconciliation, Copilot, deploy (V2)          | Planned                        |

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

| Script                                            | What it does                                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `npm run verify`                                  | Prettier check, ESLint, TypeScript type-check, Vitest, production `tsc` build                                     |
| `npm test`                                        | Unit + integration tests (Vitest)                                                                                 |
| `npm run demo`                                    | Phase 1 demo: normal auth, shared decline, technical failure, lost response, natural batch (`-- --json` for JSON) |
| `npm run generate`                                | Seeded 100,000-request NovaCommerce dataset → `data/generated/…/` (CSV + metadata)                                |
| `npm run generate -- --seed 7 --count 10000`      | Different seed / size                                                                                             |
| `npm run reset`                                   | Delete generated synthetic datasets                                                                               |
| `npm run lint` / `typecheck` / `build` / `format` | Individual checks                                                                                                 |

There is no database to seed yet: Milestone 1 keeps runtime state in memory by design
(see [DECISIONS.md](docs/DECISIONS.md) ADR-003). PostgreSQL migrations arrive in M3.

## Repository layout

```
lib/          RailIQ orchestration code (router-visible only)
  money/        integer minor units, currency exponents, FX snapshots, HALF_UP rounding
  random/       seeded, order-independent randomness
  payments/     canonical types (Zod), RailIQ-side attempt recorder
  processors/   PaymentProcessor adapter contract
  config/       versioned merchant config, synthetic FX snapshot
simulator/    synthetic world — never imported by lib/
  config/       world/traffic assumptions (versioned)
  generators/   customer, credential and payment-request generator + validation/export
  hidden/       hidden approval model and latent issuer conditions (evaluator-only)
  processor-behaviors/  independent simulated processor implementation
  scenarios/    scenario + fault-injection definitions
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
- [Milestone 1 report](docs/reports/M1_COMPLETION_REPORT.md)
