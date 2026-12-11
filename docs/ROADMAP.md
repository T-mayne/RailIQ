# Roadmap

RailIQ was built in milestones. Documents and code comments refer to them by number (M1–M14).

## Version 1 (complete, tag `v1.0.0`)

| Milestone | Scope                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------ |
| M1        | Synthetic world, population generator, processor adapter contract, simulated PSP A                     |
| M2        | PSP B and C, signed webhook delivery with delays/duplicates/reordering, scenario library               |
| M3        | Postgres schema with guard triggers, payment state machine, idempotent merchant API                    |
| M4        | Eligibility, versioned price book, bootstrap history, hierarchical approval estimator                  |
| M5        | Routing strategies, versioned policies, one safe retry, authentication, leases, recovery               |
| M6        | Processor health windows, circuit breakers, webhook ingestion, scheduler, outage demo                  |
| M7        | Metric definitions, console (overview, transactions, processors, routing, analytics, simulator), roles |
| M8        | Experiment engine and lab, reference experiments A–F, security and QA pass                             |

## Version 2 (planned)

| Milestone | Scope                                                              |
| --------- | ------------------------------------------------------------------ |
| M9        | Learned approval model with calibration and a model card           |
| M10       | Controlled exploration and adaptive routing under drift            |
| M11       | Stripe test-mode adapter behind the same contract (test keys only) |
| M12       | Fee and settlement reconciliation                                  |
| M13       | Analyst assistant that answers from stored records                 |
| M14       | Hosted demo with isolated workspaces, final security review        |

Known gaps in version 1 are listed in [LIMITATIONS.md](LIMITATIONS.md).
