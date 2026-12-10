# B3. Regional degradation (PSP A, UK)

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** When PSP A degrades for UK traffic only, do breakers isolate the region without moving healthy traffic?

- Experiment id: `exp_b_regional_e73a0a0c76ba`
- Definition SHA-256: `e73a0a0c76badeb9b86a9023255d240537ff71a053d85d709d2017fb5d6fc521`
- Scenario: `psp_a_uk_degradation` (scenario.psp_a_uk_degradation.v1); pricing: novacommerce.pricing.v1
- Population: 20,000 requests per seed, from 2026-11-18T00:00:00.000Z over 1 day(s); seeds 1, 2, 3
- Baseline arm: `failover_only`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `failover_only` Static + failover, no breaker | static_failover | 1 | off | smoothed | v1 |  |
| `failover_breaker` Static + failover + breaker | static_failover | 1 | on | smoothed | v1 |  |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `failover_only` | `failover_breaker` |
| --- | --- | --- |
| Requests authorized (any payment) | 88.24% (88.07% – 88.54%) | 88.24% (88.07% – 88.54%) |
| First-attempt authorization | 91.26% (91.15% – 91.47%) | 91.26% (91.15% – 91.47%) |
| Eventual authorization (eligible) | 92.24% (92.13% – 92.42%) | 92.24% (92.13% – 92.42%) |
| Contribution per 1,000 requests | $19,893.03 ($19,774.82 – $20,071.36) | $19,893.03 ($19,774.82 – $20,071.36) |
| Captured volume | $1,599,668.30 ($1,593,890.49 – $1,610,532.51) | $1,599,668.30 ($1,593,890.49 – $1,610,532.51) |
| Estimated fees (all attempts) | $82,039.88 ($81,508.96 – $82,878.13) | $82,039.88 ($81,508.96 – $82,878.13) |
| Effective fee rate (fees ÷ captured) | 5.13% (5.07% – 5.20%) | 5.13% (5.07% – 5.20%) |
| Unknown outcomes (of routed) | 0.275% (0.230% – 0.335%) | 0.275% (0.230% – 0.335%) |
| Technical error rate (attempts) | 1.109% (1.085% – 1.153%) | 1.109% (1.085% – 1.153%) |
| Processor latency P50 | 270 ms (269 ms – 270 ms) | 270 ms (269 ms – 270 ms) |
| Processor latency P95 | 751 ms (746 ms – 754 ms) | 751 ms (746 ms – 754 ms) |
| Attempts per request | 0.967 (0.966 – 0.968) | 0.967 (0.966 – 0.968) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) |
| Share of attempts: PSP A | 87.3% (87.0% – 87.7%) | 87.3% (87.0% – 87.7%) |
| Share of attempts: PSP B | 10.1% (10.0% – 10.2%) | 10.1% (10.0% – 10.2%) |
| Share of attempts: PSP C | 2.6% (2.3% – 2.8%) | 2.6% (2.3% – 2.8%) |

## Paired differences against `failover_only`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `failover_breaker` | first_attempt_auth_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `failover_breaker` | eventual_auth_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `failover_breaker` | request_auth_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `failover_breaker` | captured_volume | +$0.00 | +$0.00 to +$0.00 | +$0.00, +$0.00, +$0.00 | no |
| `failover_breaker` | estimated_fees | +$0.00 | +$0.00 to +$0.00 | +$0.00, +$0.00, +$0.00 | no |
| `failover_breaker` | contribution_per_1000_requests | +$0.00 | +$0.00 to +$0.00 | +$0.00, +$0.00, +$0.00 | no |
| `failover_breaker` | effective_fee_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `failover_breaker` | unknown_outcome_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `failover_breaker` | latency_p50_ms | +0 ms | +0 ms to +0 ms | +0 ms, +0 ms, +0 ms | no |
| `failover_breaker` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |

## Focus: UK issuers

| Arm | Payments | First-attempt auth | Eventual auth | Contribution per 1,000 payments | PSP A / B / C share |
| --- | --- | --- | --- | --- | --- |
| `failover_only` | 4000 | 86.38% | 90.57% | $18,996.49 | 89.3% / 7.9% / 2.9% |
| `failover_breaker` | 4000 | 86.38% | 90.57% | $18,996.49 | 89.3% / 7.9% / 2.9% |

## Caveats

- Breaker scopes are per region; a country-level fault inside a region dilutes the signal.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run b_regional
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
  "scenario": "scenario.psp_a_uk_degradation.v1",
  "pricing_book": "novacommerce.pricing.v1",
  "registry": "novacommerce.capabilities.v1",
  "breaker": "breaker.v1",
  "fx": "fx_synthetic_2026_11_v1",
  "world": "novacommerce.world.v2",
  "populations": {
    "1": "60d73c3d052ca9c020826f2c70637e5a565be465466f1947368a00119f79dfc6",
    "2": "b11e04a0f339a81d8f0c66151d64f3a94a53f7ffc15598bd7aabd8f240054af9",
    "3": "05cc20ea383a27c264977f805145bca26b6e4ec6b798c0cf383ba7f312a80814"
  },
  "method": {
    "comparison": "Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).",
    "common_random_numbers": "Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).",
    "contribution": "Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.",
    "naive_resubmission": "Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.",
    "evaluator_only": "True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.",
    "limits": "Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty."
  },
  "started_at": "2026-12-10T16:27:34.219Z",
  "finished_at": "2026-12-10T16:28:04.671Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `failover_only` | 4.8 s | 4.8 s | 4.9 s |
| `failover_breaker` | 5.0 s | 5.2 s | 5.0 s |
