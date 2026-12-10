# D2. Reverse drift (PSP B improves)

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** When the preferred route gets slightly better instead of worse, does the frozen estimator lose anything?

- Experiment id: `exp_d_reverse_drift_3deeab48ec78`
- Definition SHA-256: `3deeab48ec7828b5a0d4e3cc0c29c4d8620ab13f49ecbc747d5d0b90366aa109`
- Scenario: `uk_mastercard_reverse_drift` (scenario.uk_mastercard_reverse_drift.v1); pricing: novacommerce.pricing.v1
- Population: 30,000 requests per seed, from 2026-11-08T00:00:00.000Z over 20 day(s); seeds 1, 2, 3
- Baseline arm: `static_failover`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `static_failover` Static primary + failover | static_failover | 1 | on | smoothed | v1 |  |
| `ec_frozen` Expected contribution, frozen estimates | expected_contribution | 1 | on | smoothed | v1 |  |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `static_failover` | `ec_frozen` |
| --- | --- | --- |
| Requests authorized (any payment) | 88.38% (88.00% – 88.60%) | 88.90% (88.70% – 89.04%) |
| First-attempt authorization | 92.21% (91.95% – 92.46%) | 92.60% (92.50% – 92.72%) |
| Eventual authorization (eligible) | 92.33% (92.04% – 92.59%) | 92.87% (92.78% – 93.00%) |
| Contribution per 1,000 requests | $20,117.82 ($19,967.21 – $20,263.16) | $20,542.79 ($20,391.97 – $20,740.03) |
| Captured volume | $2,418,998.12 ($2,402,616.07 – $2,438,000.64) | $2,433,038.49 ($2,416,505.13 – $2,457,207.18) |
| Estimated fees (all attempts) | $122,164.94 ($121,220.95 – $123,505.31) | $113,627.91 ($112,730.01 – $114,961.20) |
| Effective fee rate (fees ÷ captured) | 5.05% (5.02% – 5.07%) | 4.67% (4.65% – 4.68%) |
| Unknown outcomes (of routed) | 0.224% (0.220% – 0.230%) | 0.234% (0.233% – 0.237%) |
| Technical error rate (attempts) | 0.189% (0.174% – 0.201%) | 0.335% (0.295% – 0.358%) |
| Processor latency P50 | 245 ms (244 ms – 245 ms) | 262 ms (261 ms – 263 ms) |
| Processor latency P95 | 415 ms (413 ms – 417 ms) | 476 ms (475 ms – 477 ms) |
| Attempts per request | 0.959 (0.957 – 0.961) | 0.960 (0.959 – 0.962) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) |
| Share of attempts: PSP A | 88.0% (87.9% – 88.1%) | 20.7% (20.6% – 20.9%) |
| Share of attempts: PSP B | 9.4% (9.3% – 9.5%) | 53.4% (53.2% – 53.6%) |
| Share of attempts: PSP C | 2.6% (2.5% – 2.6%) | 25.8% (25.7% – 26.1%) |

## Paired differences against `static_failover`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `ec_frozen` | first_attempt_auth_rate | +0.40 pp | +0.04 pp to +0.76 pp | +0.26 pp, +0.55 pp, +0.38 pp | yes |
| `ec_frozen` | eventual_auth_rate | +0.54 pp | +0.11 pp to +0.96 pp | +0.41 pp, +0.73 pp, +0.47 pp | yes |
| `ec_frozen` | request_auth_rate | +0.51 pp | +0.11 pp to +0.92 pp | +0.40 pp, +0.70 pp, +0.45 pp | yes |
| `ec_frozen` | captured_volume | +$14,040.37 | +$1,389.62 to +$26,691.12 | +$9,025.51, +$19,206.54, +$13,889.06 | yes |
| `ec_frozen` | estimated_fees | −$8,537.03 | −$8,643.85 to −$8,430.22 | −$8,490.94, −$8,544.11, −$8,576.05 | yes |
| `ec_frozen` | contribution_per_1000_requests | +$424.97 | +$296.30 to +$553.64 | +$373.29, +$476.87, +$424.76 | yes |
| `ec_frozen` | effective_fee_rate | −0.38 pp | −0.40 pp to −0.36 pp | −0.37 pp, −0.39 pp, −0.38 pp | yes |
| `ec_frozen` | unknown_outcome_rate | +0.01 pp | +0.00 pp to +0.02 pp | +0.01 pp, +0.01 pp, +0.01 pp | yes |
| `ec_frozen` | latency_p50_ms | +17 ms | +15 ms to +19 ms | +16 ms, +18 ms, +17 ms | yes |
| `ec_frozen` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |

## Focus: UK Mastercard after the change

| Arm | Payments | First-attempt auth | Eventual auth | Contribution per 1,000 payments | PSP A / B / C share |
| --- | --- | --- | --- | --- | --- |
| `static_failover` | 2027 | 90.42% | 90.58% | $20,238.65 | 93.4% / 3.5% / 3.1% |
| `ec_frozen` | 2027 | 95.18% | 95.45% | $21,841.41 | 3.3% / 93.6% / 3.1% |

## Caveats

- A control case: adaptation should not be needed here, so no gain is the expected result.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run d_reverse_drift
```

Same definition, seeds, software commit and model reproduce identical metrics (`npm run experiment -- verify <key>` re-runs and compares).

## Manifest

```json
{
  "runner": "experiment-core.v1",
  "software": {
    "commit": "c651eeeb03e5",
    "dirty": true,
    "source_sha256": "8b4aea1e8452d233a04b99a8710a29102cfbe31782bc0dd9baf86cfac34ffda8"
  },
  "model": "hbb_04e94248072a",
  "model_data_sha256": "d88080518464636e089acccb046c5e1f34a9d985a4e1dc411e2dcc5b538485f3",
  "latency_model": "lat_55b7a8c4d8cb",
  "scenario": "scenario.uk_mastercard_reverse_drift.v1",
  "pricing_book": "novacommerce.pricing.v1",
  "registry": "novacommerce.capabilities.v1",
  "breaker": "breaker.v1",
  "fx": "fx_synthetic_2026_11_v1",
  "world": "novacommerce.world.v2",
  "populations": {
    "1": "c0459c6ed6e936ef6d472a5e34a85669ef9502c3f6453e8cae6ab6db4f6e3ca5",
    "2": "24065c104d3abb2dc25a4a32262da8295d288b9b95379acf57a484ce975fc913",
    "3": "c7697f3608f4dfa1e2c183216ac5b3e9adce95151744a86279af6d2921ecd2b2"
  },
  "method": {
    "comparison": "Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).",
    "common_random_numbers": "Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).",
    "contribution": "Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.",
    "naive_resubmission": "Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.",
    "evaluator_only": "True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.",
    "limits": "Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty."
  },
  "started_at": "2026-12-10T16:30:24.605Z",
  "finished_at": "2026-12-10T16:31:16.424Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `static_failover` | 8.5 s | 8.6 s | 8.6 s |
| `ec_frozen` | 8.4 s | 8.7 s | 8.3 s |
