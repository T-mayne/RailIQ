# E. Retry policy (PSP A degraded in the UK)

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** Compared with no retry, what does RailIQ's single safe retry recover, and what does a naive resubmit-everything comparator cost in extra attempts, fees and duplicate authorizations?

- Experiment id: `exp_e_retry_c70113d3a724`
- Definition SHA-256: `c70113d3a72427bc0eca3ffd5a75c2337caa25c75721d73f131d464456f54d0c`
- Scenario: `psp_a_uk_degradation` (scenario.psp_a_uk_degradation.v1); pricing: novacommerce.pricing.v1
- Population: 20,000 requests per seed, from 2026-11-18T00:00:00.000Z over 1 day(s); seeds 1, 2, 3
- Baseline arm: `no_retry`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `no_retry` No retry | static_failover | 0 | on | smoothed | v1 |  |
| `safe_retry` One safe retry (confirmed technical failure only) | static_failover | 1 | on | smoothed | v1 |  |
| `naive_resubmit` Naive: resubmit every failure and unknown (simulated only) | static_failover | 0 | on | smoothed | v1 | naive resubmission (simulated only) |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `no_retry` | `safe_retry` | `naive_resubmit` |
| --- | --- | --- | --- |
| Requests authorized (any payment) | 87.31% (87.14% – 87.63%) | 88.24% (88.07% – 88.54%) | 91.52% (91.34% – 91.72%) |
| First-attempt authorization | 91.26% (91.15% – 91.47%) | 91.26% (91.15% – 91.47%) | 88.59% (88.44% – 88.85%) |
| Eventual authorization (eligible) | 91.26% (91.15% – 91.47%) | 92.24% (92.13% – 92.42%) | 88.59% (88.44% – 88.85%) |
| Contribution per 1,000 requests | $19,678.80 ($19,528.22 – $19,857.86) | $19,893.03 ($19,774.82 – $20,071.36) | $20,704.81 ($20,574.24 – $20,952.69) |
| Captured volume | $1,582,120.67 ($1,574,352.39 – $1,593,123.53) | $1,599,668.30 ($1,593,890.49 – $1,610,532.51) | $1,675,692.02 ($1,664,058.59 – $1,691,483.34) |
| Estimated fees (all attempts) | $81,060.27 ($80,659.56 – $81,741.29) | $82,039.88 ($81,508.96 – $82,878.13) | $88,611.40 ($87,732.82 – $89,710.10) |
| Effective fee rate (fees ÷ captured) | 5.12% (5.07% – 5.19%) | 5.13% (5.07% – 5.20%) | 5.29% (5.23% – 5.37%) |
| Unknown outcomes (of routed) | 0.274% (0.224% – 0.335%) | 0.275% (0.230% – 0.335%) | 0.282% (0.242% – 0.333%) |
| Technical error rate (attempts) | 1.120% (1.096% – 1.166%) | 1.109% (1.085% – 1.153%) | 1.128% (1.078% – 1.164%) |
| Processor latency P50 | 269 ms (269 ms – 269 ms) | 270 ms (269 ms – 270 ms) | 270 ms (270 ms – 271 ms) |
| Processor latency P95 | 752 ms (748 ms – 755 ms) | 751 ms (746 ms – 754 ms) | 758 ms (756 ms – 760 ms) |
| Attempts per request | 0.957 (0.956 – 0.958) | 0.967 (0.966 – 0.968) | 1.035 (1.034 – 1.037) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) | 1573 (1522 – 1619) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 39.0 (32.0 – 46.0) |
| Share of attempts: PSP A | 88.3% (88.0% – 88.6%) | 87.3% (87.0% – 87.7%) | 88.1% (87.8% – 88.5%) |
| Share of attempts: PSP B | 9.1% (9.1% – 9.2%) | 10.1% (10.0% – 10.2%) | 9.2% (9.1% – 9.4%) |
| Share of attempts: PSP C | 2.6% (2.3% – 2.8%) | 2.6% (2.3% – 2.8%) | 2.6% (2.3% – 2.8%) |

## Paired differences against `no_retry`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `safe_retry` | first_attempt_auth_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `safe_retry` | eventual_auth_rate | +0.97 pp | +0.92 pp to +1.03 pp | +0.96 pp, +0.97 pp, +1.00 pp | yes |
| `safe_retry` | request_auth_rate | +0.93 pp | +0.88 pp to +0.98 pp | +0.91 pp, +0.93 pp, +0.95 pp | yes |
| `safe_retry` | captured_volume | +$17,547.63 | +$11,050.29 to +$24,044.96 | +$15,004.39, +$17,408.98, +$20,229.51 | yes |
| `safe_retry` | estimated_fees | +$979.61 | +$617.85 to +$1,341.36 | +$849.40, +$952.58, +$1,136.84 | yes |
| `safe_retry` | contribution_per_1000_requests | +$214.23 | +$134.71 to +$293.75 | +$182.60, +$213.51, +$246.60 | yes |
| `safe_retry` | effective_fee_rate | +0.00 pp | +0.00 pp to +0.01 pp | +0.01 pp, +0.00 pp, +0.01 pp | yes |
| `safe_retry` | unknown_outcome_rate | +0.00 pp | −0.01 pp to +0.01 pp | +0.01 pp, +0.00 pp, +0.00 pp | no |
| `safe_retry` | latency_p50_ms | +1 ms | −1 ms to +2 ms | +1 ms, +0 ms, +1 ms | no |
| `safe_retry` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `naive_resubmit` | first_attempt_auth_rate | −2.67 pp | −2.80 pp to −2.55 pp | −2.62 pp, −2.69 pp, −2.72 pp | yes |
| `naive_resubmit` | eventual_auth_rate | −2.68 pp | −2.81 pp to −2.55 pp | −2.62 pp, −2.70 pp, −2.72 pp | yes |
| `naive_resubmit` | request_auth_rate | +4.21 pp | +3.89 pp to +4.54 pp | +4.10 pp, +4.36 pp, +4.19 pp | yes |
| `naive_resubmit` | captured_volume | +$93,571.35 | +$75,442.05 to +$111,700.65 | +$85,172.49, +$98,359.81, +$97,181.75 | yes |
| `naive_resubmit` | estimated_fees | +$7,551.13 | +$6,431.19 to +$8,671.07 | +$7,073.26, +$7,611.33, +$7,968.81 | yes |
| `naive_resubmit` | contribution_per_1000_requests | +$1,026.01 | +$801.98 to +$1,250.05 | +$923.92, +$1,094.83, +$1,059.29 | yes |
| `naive_resubmit` | effective_fee_rate | +0.16 pp | +0.14 pp to +0.19 pp | +0.16 pp, +0.16 pp, +0.17 pp | yes |
| `naive_resubmit` | unknown_outcome_rate | +0.01 pp | −0.02 pp to +0.03 pp | +0.02 pp, −0.00 pp, +0.01 pp | no |
| `naive_resubmit` | latency_p50_ms | +1 ms | −0 ms to +3 ms | +2 ms, +1 ms, +1 ms | no |
| `naive_resubmit` | true_duplicate_requests | +39.0 | +21.6 to +56.4 | +32.0, +46.0, +39.0 | yes |

## Focus: UK issuers

| Arm | Payments | First-attempt auth | Eventual auth | Contribution per 1,000 payments | PSP A / B / C share |
| --- | --- | --- | --- | --- | --- |
| `no_retry` | 4000 | 86.38% | 86.38% | $18,060.60 | 93.3% / 3.7% / 3.0% |
| `safe_retry` | 4000 | 86.38% | 90.57% | $18,996.49 | 89.3% / 7.9% / 2.9% |
| `naive_resubmit` | 4502 | 84.23% | 84.23% | $17,959.69 | 93.5% / 3.6% / 2.9% |

## Caveats

- The naive comparator is deliberately unsafe and exists only inside the experiment runner.
- A resubmission shares the original's issuer condition but draws fresh route outcomes (ADR-041); real issuers may decline repeated attempts more often.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run e_retry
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
  "started_at": "2026-12-10T16:31:16.518Z",
  "finished_at": "2026-12-10T16:32:04.298Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `no_retry` | 4.9 s | 5.0 s | 5.3 s |
| `safe_retry` | 5.0 s | 5.0 s | 5.3 s |
| `naive_resubmit` | 5.3 s | 5.6 s | 5.5 s |
