# RailIQ

A research prototype of a payment orchestration layer: for each card payment it picks one of
several payment processors (PSPs) to maximize expected merchant contribution, handles processor
failures without double-charging anyone, and records why it made each decision.

It runs entirely against a simulated world. The merchant (NovaCommerce), its customers, cards
and three processors (PSP A, B, C) are synthetic. Each processor has hidden approval behaviour
that the router can only learn from observed outcomes.

> **Not production software.** All data is synthetic. No real cards, credentials or money are
> involved. Not PCI DSS assessed.

## What it does

- **Routes on economics.** For each payment it builds a candidate list and applies the hard
  rules first: eligibility, card-network and credential compatibility, authentication,
  processor health. Then it scores each remaining route as
  `p × (amount × margin − success fee) − (1 − p) × failure fee`, where `p` comes from an
  approval estimator trained on past outcomes and fees from a versioned price book. Six
  simpler strategies (static primary, static with failover, round-robin, least-cost,
  highest-approval, lowest-latency) are available for comparison.
- **Fails safely.** Every operation's intent is written to Postgres before the processor is
  called. Lost responses become `unknown`; an unknown authorization is never sent to a second
  processor. A recovery job resolves it instead. There is at most one retry, only on
  retry-safe failures. Circuit breakers take a failing processor out of rotation.
- **Explains itself.** Every payment stores a decision trace: candidates, exclusions with
  reasons, estimates, fees, and the policy, model and price-book versions used.
- **Measures itself.** An experiment runner replays identical synthetic traffic through
  different strategies with shared hidden outcomes (common random numbers) and reports paired
  differences with 95% intervals over seeds.

## Results

From the stored reference experiments in [`docs/reports/experiments/`](docs/reports/experiments/)
(3 seeds each, mean paired difference against the baseline, 95% t-interval). These numbers
describe the simulated world only, and some go against RailIQ:

| Experiment                              | Finding                                                                                                                                                                                                         |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Baseline** (100,000 requests/seed) | Expected-contribution routing adds **+$373.71 per 1,000 requests** (+$193 to +$554) over static routing. **Least-cost does better: +$456.02** (+$224 to +$688). In this world, fee gaps outweigh approval gaps. |
| **B. PSP A outage** (20,000/seed)       | Failover recovers +$1,839 per 1,000 requests over no failover. Adding the circuit breaker barely changes the result; a correlated-outage variant (B3) shows the breaker doesn't engage at all.                  |
| **D. Drift** (30,000/seed)              | When PSP B degrades for UK Mastercard, a frozen estimator keeps routing there: first-attempt authorization in that segment falls from 93.84% (static) to 86.40%.                                                |
| **E. Retry** (20,000/seed)              | One safe retry: +0.93 pp authorized, zero duplicate charges. Naive resubmission: +4.21 pp, but **39 customers charged twice** per 20,000 requests.                                                              |

Each report includes its manifest (definition hash, seeds, model and price-book versions,
source hash) and can be re-run and compared: `npm run experiment -- verify <key>`.

## Quick start

Requirements: Node.js 22 or later, npm. The console and API also need
[Docker Desktop](https://www.docker.com/products/docker-desktop/) for a local Supabase Postgres.

**Without a database** (simulator and engine only):

```bash
npm install
npm run verify      # format, lint, typecheck, tests, build
npm run demo        # a few scripted payments through the simulated processors
npm run generate    # 100,000-request synthetic dataset -> data/generated/
```

**Full console:**

```bash
npm run db:start                  # local Supabase (Postgres on 127.0.0.1:54322)
npm run db:reset                  # apply migrations
npm run bootstrap && npm run train  # synthetic history + approval estimator
npm run db:seed                   # synthetic merchant and cards; writes .env.local
npm run populate                  # 20,000 payments through the real API
npm run dev                       # http://localhost:3000/login
```

Sign in as `viewer`, `analyst` or `admin` (synthetic roles, no passwords). Worth looking at:

- **Transactions → any payment:** the decision trace and event timeline.
- **Processors** (admin): start a PSP A outage and watch breakers and routing react.
- **Experiments:** run a comparison (up to 5,000 requests × 3 seeds × 4 strategies) or open
  the reference experiments.

Calling the API directly:

```bash
curl -s -X POST http://localhost:3000/api/v1/payments \
  -H "Authorization: Bearer $RAILIQ_TEST_API_KEY" -H "Idempotency-Key: order_1" \
  -H "Content-Type: application/json" \
  -d '{"order_id":"order_1","amount_minor":10000,"currency":"USD","credential_id":"cred_000034"}'
```

`RAILIQ_TEST_API_KEY` is written to `.env.local` by `db:seed`.

### Other commands

| Command                                                                   | Purpose                                                        |
| ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `npm run test:db`                                                         | Full test suite including Postgres, on an isolated database    |
| `npm run test:e2e`                                                        | Playwright browser tests                                       |
| `npm run experiment -- list \| run <key> \| verify <key>`                 | Reference experiments                                          |
| `npm run score -- --credential cred_000034 --amount 10000 --currency GBP` | Explain one routing decision without calling a processor       |
| `npm run demo:outage`                                                     | Scripted outage comparison                                     |
| `npm run qa:simulator` / `qa:estimator`                                   | Evaluator reports on simulator calibration and estimator error |
| `npm run security:scan`                                                   | Secret scan of the repo and build output                       |
| `npm run reset`                                                           | Delete generated data                                          |

## How it's built

TypeScript (strict), Next.js, Postgres (Supabase locally), Zod, Vitest, Playwright.

```
lib/         Orchestration: money, eligibility, pricing, estimation, routing, payments,
             store, API handlers, experiment statistics. Framework-free.
simulator/   The synthetic world: population generator, hidden processor behaviour,
             scenarios, webhook delivery, experiment runner.
server/      Composition root that wires lib/ and simulator/ for Next.js.
app/         Console pages and the /api/v1 route.
supabase/    SQL migrations, including database-enforced invariants.
scripts/     CLIs for generation, training, experiments and operations.
tests/       Unit, integration (memory and Postgres stores) and end-to-end tests.
```

`lib/` cannot import `simulator/` (enforced by ESLint and a test), so the router never sees
the hidden behaviour it's being evaluated against. Money is integer minor units throughout.
All randomness is seeded.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) · [Routing engine](docs/ROUTING_ENGINE.md) · [Simulation](docs/SIMULATION_SPEC.md)
- [Experiment methodology](docs/EXPERIMENT_METHODOLOGY.md) · [Reference results](docs/reports/experiments/)
- [API](docs/API_SPEC.md) · [OpenAPI](docs/openapi/openapi.yaml) · [Data dictionary](docs/DATA_DICTIONARY.md)
- [Design decisions](docs/DECISIONS.md) · [Engineering principles](docs/ENGINEERING_PRINCIPLES.md)
- [Security](docs/SECURITY.md) · [Test plan](docs/TEST_PLAN.md) · [Limitations](docs/LIMITATIONS.md) · [Deployment](docs/DEPLOYMENT.md)
- [Product requirements](docs/PRD.md) · [Roadmap](docs/ROADMAP.md)

## Status

Version 1.0.0: simulator, payments core, routing, reliability, console and experiments.
Planned next: a learned approval model, adaptive routing under drift, a Stripe test-mode
adapter, fee reconciliation, an analyst assistant, and a hosted demo.

## Licence

[MIT](LICENSE).
