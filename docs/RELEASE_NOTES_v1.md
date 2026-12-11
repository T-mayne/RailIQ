# RailIQ v1.0.0 — release notes (local, non-production)

**Rail Analysis Labs, Experiment 001.** A simulation-first payment orchestration research
prototype. Synthetic data and simulated processors only. Nothing has been deployed or
published, and this tag lives only in the local repository.

## What V1 contains (M1–M8)

- **Synthetic world (M1–M2):** NovaCommerce, 100k-payment generator, three simulated
  processors with hidden behaviour, scenario library, webhook delivery with delays, duplicates
  and reordering.
- **Payments core (M3):** Postgres schema with guard triggers, payment state machine,
  idempotent API, a canonical payment separate from attempts, operations and events.
- **Decisions (M4–M5):** eligibility and credential compatibility first; versioned pricing;
  hierarchical approval estimator; seven strategies; versioned policies; one safe retry;
  unknown authorizations never rerouted; leases and recovery.
- **Reliability (M6):** health windows, circuit breakers, signed webhook ingestion, scheduler.
- **Console (M7):** central metric definitions, Overview, Transactions with full decision trace,
  Processors, Routing, Analytics, Simulator; roles (viewer, analyst, admin) enforced
  server-side.
- **Experiments (M8):**
  - pre-registered reference experiments A–F with paired seed statistics, common random
    numbers, immutable stored results and reproducible manifests;
  - a bounded lab screen and API;
  - a north star from a completed experiment only.

## Measured results

See `docs/reports/experiments/` and the [M8a report](reports/M8A_COMPLETION_REPORT.md).
These include results unfavourable to RailIQ (A: least-cost beats expected-contribution; B3:
the breaker does not engage; D: a frozen model loses in a drifting segment).

## Verification at tag time

See [M8b report §3](reports/M8B_COMPLETION_REPORT.md) for the exact commands and counts.

## Not in V1

ML model (M9), adaptive routing (M10), Stripe sandbox (M11), reconciliation (M12), Copilot
(M13), deployment (M14). Full list: [LIMITATIONS.md](LIMITATIONS.md).
