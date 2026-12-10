# B2. All-provider incident (30 minutes)

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** When every processor fails at once, does failover help at all, and how many payments are left unknown or failed?

- Experiment id: `exp_b_correlated_5ed1d3128f16`
- Definition SHA-256: `5ed1d3128f16bab01230e60b7a02ba512b3ff4779777a6a3575d9eafb0f635a2`
- Scenario: `correlated_outage` (scenario.correlated_outage.v1); pricing: novacommerce.pricing.v1
- Population: 20,000 requests per seed, from 2026-11-22T00:00:00.000Z over 1 day(s); seeds 1, 2, 3
- Baseline arm: `no_failover`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `no_failover` Static primary, no failover, no breaker | static_primary | 0 | off | smoothed | v1 |  |
| `failover_breaker` Static + failover + breaker | static_failover | 1 | on | smoothed | v1 |  |
| `ec_breaker` Expected contribution + breaker | expected_contribution | 1 | on | smoothed | v1 |  |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `no_failover` | `failover_breaker` | `ec_breaker` |
| --- | --- | --- | --- |
| Requests authorized (any payment) | 86.60% (86.30% – 86.77%) | 86.74% (86.39% – 86.93%) | 87.09% (86.83% – 87.46%) |
| First-attempt authorization | 90.53% (90.31% – 90.65%) | 90.53% (90.31% – 90.65%) | 90.78% (90.57% – 91.12%) |
| Eventual authorization (eligible) | 90.53% (90.31% – 90.65%) | 90.67% (90.40% – 90.82%) | 91.04% (90.86% – 91.38%) |
| Contribution per 1,000 requests | $19,249.99 ($19,158.02 – $19,374.28) | $19,239.01 ($19,149.24 – $19,383.07) | $19,635.13 ($19,545.87 – $19,729.39) |
| Captured volume | $1,551,515.97 ($1,545,749.29 – $1,557,315.68) | $1,554,426.60 ($1,549,193.29 – $1,561,419.32) | $1,562,049.02 ($1,558,149.84 – $1,565,496.40) |
| Estimated fees (all attempts) | $80,455.03 ($79,709.02 – $81,091.59) | $81,547.76 ($80,764.45 – $82,105.61) | $75,912.09 ($75,061.16 – $76,527.49) |
| Effective fee rate (fees ÷ captured) | 5.19% (5.12% – 5.23%) | 5.25% (5.17% – 5.29%) | 4.86% (4.79% – 4.91%) |
| Unknown outcomes (of routed) | 0.220% (0.199% – 0.240%) | 0.228% (0.209% – 0.246%) | 0.256% (0.219% – 0.298%) |
| Technical error rate (attempts) | 2.065% (2.020% – 2.105%) | 3.548% (3.530% – 3.574%) | 3.653% (3.559% – 3.718%) |
| Processor latency P50 | 244 ms (243 ms – 245 ms) | 245 ms (244 ms – 246 ms) | 262 ms (262 ms – 262 ms) |
| Processor latency P95 | 415 ms (414 ms – 416 ms) | 418 ms (417 ms – 419 ms) | 473 ms (472 ms – 474 ms) |
| Attempts per request | 0.957 (0.956 – 0.957) | 0.973 (0.972 – 0.974) | 0.974 (0.974 – 0.975) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) |
| Share of attempts: PSP A | 88.4% (88.3% – 88.6%) | 86.9% (86.8% – 87.0%) | 21.6% (21.5% – 21.7%) |
| Share of attempts: PSP B | 9.1% (8.9% – 9.2%) | 10.6% (10.4% – 10.7%) | 52.7% (52.6% – 52.8%) |
| Share of attempts: PSP C | 2.5% (2.4% – 2.6%) | 2.5% (2.4% – 2.6%) | 25.7% (25.5% – 25.8%) |

## Paired differences against `no_failover`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `failover_breaker` | first_attempt_auth_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `failover_breaker` | eventual_auth_rate | +0.14 pp | +0.03 pp to +0.24 pp | +0.16 pp, +0.09 pp, +0.17 pp | yes |
| `failover_breaker` | request_auth_rate | +0.13 pp | +0.03 pp to +0.23 pp | +0.15 pp, +0.09 pp, +0.16 pp | yes |
| `failover_breaker` | captured_volume | +$2,910.63 | −$892.96 to +$6,714.23 | +$3,444.00, +$1,184.26, +$4,103.64 | no |
| `failover_breaker` | estimated_fees | +$1,092.72 | +$837.91 to +$1,347.54 | +$1,208.72, +$1,014.02, +$1,055.43 | yes |
| `failover_breaker` | contribution_per_1000_requests | −$10.98 | −$63.02 to +$41.06 | −$8.78, −$32.94, +$8.78 | no |
| `failover_breaker` | effective_fee_rate | +0.06 pp | +0.05 pp to +0.08 pp | +0.07 pp, +0.06 pp, +0.05 pp | yes |
| `failover_breaker` | unknown_outcome_rate | +0.01 pp | +0.00 pp to +0.02 pp | +0.01 pp, +0.01 pp, +0.01 pp | yes |
| `failover_breaker` | latency_p50_ms | +1 ms | −1 ms to +2 ms | +1 ms, +1 ms, +0 ms | no |
| `failover_breaker` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `ec_breaker` | first_attempt_auth_rate | +0.24 pp | −0.38 pp to +0.87 pp | +0.49 pp, +0.25 pp, −0.01 pp | no |
| `ec_breaker` | eventual_auth_rate | +0.50 pp | −0.18 pp to +1.19 pp | +0.76 pp, +0.54 pp, +0.21 pp | no |
| `ec_breaker` | request_auth_rate | +0.48 pp | −0.18 pp to +1.14 pp | +0.73 pp, +0.52 pp, +0.20 pp | no |
| `ec_breaker` | captured_volume | +$10,533.06 | −$2,977.51 to +$24,043.62 | +$16,751.54, +$6,666.91, +$8,180.72 | no |
| `ec_breaker` | estimated_fees | −$4,542.94 | −$4,833.46 to −$4,252.43 | −$4,416.87, −$4,564.10, −$4,647.86 | yes |
| `ec_breaker` | contribution_per_1000_requests | +$385.14 | +$195.06 to +$575.23 | +$472.12, +$328.21, +$355.10 | yes |
| `ec_breaker` | effective_fee_rate | −0.33 pp | −0.36 pp to −0.30 pp | −0.34 pp, −0.32 pp, −0.32 pp | yes |
| `ec_breaker` | unknown_outcome_rate | +0.04 pp | −0.11 pp to +0.19 pp | +0.03 pp, +0.10 pp, −0.02 pp | no |
| `ec_breaker` | latency_p50_ms | +18 ms | +15 ms to +21 ms | +17 ms, +19 ms, +17 ms | yes |
| `ec_breaker` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |

## Focus: Incident window 03:00–03:30 UTC

| Arm | Payments | First-attempt auth | Eventual auth | Contribution per 1,000 payments | PSP A / B / C share |
| --- | --- | --- | --- | --- | --- |
| `no_failover` | 361 | 0.00% | 0.00% | −$3,732.65 | 86.7% / 10.2% / 3.1% |
| `failover_breaker` | 361 | 0.00% | 0.00% | −$6,408.70 | 47.2% / 51.1% / 1.7% |
| `ec_breaker` | 361 | 0.00% | 0.00% | −$6,269.09 | 41.7% / 27.0% / 31.3% |

## Caveats

- Expected finding: no routing strategy can recover an all-provider incident; this experiment exists so that a negative result is recorded.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run b_correlated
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
  "scenario": "scenario.correlated_outage.v1",
  "pricing_book": "novacommerce.pricing.v1",
  "registry": "novacommerce.capabilities.v1",
  "breaker": "breaker.v1",
  "fx": "fx_synthetic_2026_11_v1",
  "world": "novacommerce.world.v2",
  "populations": {
    "1": "c9041280046a80d2999cdca1e8a14a922a82c9b1085df9ae16728eb24753e43b",
    "2": "105e0a72efd185c52683cd2c16853199af65c9dd3415772164a747c405256fe6",
    "3": "a9b9233db3ea530ae2a1c8221ec0e9cf8cfd16f3d9383b5261a98310d2c070f3"
  },
  "method": {
    "comparison": "Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).",
    "common_random_numbers": "Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).",
    "contribution": "Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.",
    "naive_resubmission": "Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.",
    "evaluator_only": "True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.",
    "limits": "Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty."
  },
  "started_at": "2026-12-10T16:26:47.915Z",
  "finished_at": "2026-12-10T16:27:34.140Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `no_failover` | 4.9 s | 4.7 s | 5.2 s |
| `failover_breaker` | 5.3 s | 4.9 s | 5.1 s |
| `ec_breaker` | 5.0 s | 5.2 s | 5.1 s |
