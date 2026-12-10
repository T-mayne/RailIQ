# C. Pricing change (PSP B 2.5% → 2.9% on 2026-11-20)

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** When PSP B raises its fee mid-period, how do route choices and contribution change for cost-aware strategies?

- Experiment id: `exp_c_pricing_4c4b0f6ab19c`
- Definition SHA-256: `4c4b0f6ab19c1c697ee542d426c855594a689875a38d4f7f9e291732ca71b5f0`
- Scenario: `normal` (scenario.normal.v1); pricing: novacommerce.pricing.v1
- Population: 20,000 requests per seed, from 2026-11-19T00:00:00.000Z over 2 day(s); seeds 1, 2, 3
- Baseline arm: `ec_old_pricing`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `ec_old_pricing` Expected contribution, old pricing | expected_contribution | 1 | on | smoothed | v1 |  |
| `ec_new_pricing` Expected contribution, PSP B increase | expected_contribution | 1 | on | smoothed | b_increase |  |
| `lc_old_pricing` Least cost, old pricing | least_cost | 1 | on | smoothed | v1 |  |
| `lc_new_pricing` Least cost, PSP B increase | least_cost | 1 | on | smoothed | b_increase |  |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `ec_old_pricing` | `ec_new_pricing` | `lc_old_pricing` | `lc_new_pricing` |
| --- | --- | --- | --- | --- |
| Requests authorized (any payment) | 88.61% (88.41% – 88.72%) | 88.61% (88.35% – 88.78%) | 88.42% (88.34% – 88.47%) | 88.00% (87.88% – 88.11%) |
| First-attempt authorization | 92.36% (92.12% – 92.52%) | 92.36% (92.06% – 92.57%) | 92.15% (92.06% – 92.27%) | 91.67% (91.56% – 91.83%) |
| Eventual authorization (eligible) | 92.60% (92.37% – 92.76%) | 92.60% (92.31% – 92.83%) | 92.41% (92.30% – 92.50%) | 91.97% (91.81% – 92.14%) |
| Contribution per 1,000 requests | $20,486.43 ($20,381.25 – $20,557.66) | $20,389.50 ($20,230.43 – $20,513.39) | $20,557.38 ($20,505.09 – $20,635.83) | $20,355.78 ($20,194.16 – $20,548.22) |
| Captured volume | $1,617,714.69 ($1,612,188.87 – $1,622,131.43) | $1,618,203.54 ($1,609,114.96 – $1,626,395.18) | $1,614,126.52 ($1,611,158.43 – $1,619,270.01) | $1,607,390.05 ($1,597,887.10 – $1,620,264.10) |
| Estimated fees (all attempts) | $75,585.85 ($75,239.81 – $76,031.57) | $77,671.13 ($77,236.75 – $78,125.95) | $73,090.32 ($72,723.09 – $73,483.57) | $75,101.48 ($74,706.59 – $75,482.92) |
| Effective fee rate (fees ÷ captured) | 4.67% (4.65% – 4.72%) | 4.80% (4.77% – 4.86%) | 4.53% (4.51% – 4.56%) | 4.67% (4.64% – 4.72%) |
| Unknown outcomes (of routed) | 0.228% (0.220% – 0.240%) | 0.211% (0.199% – 0.230%) | 0.233% (0.214% – 0.251%) | 0.192% (0.178% – 0.214%) |
| Technical error rate (attempts) | 0.304% (0.287% – 0.318%) | 0.306% (0.266% – 0.344%) | 0.320% (0.297% – 0.354%) | 0.359% (0.333% – 0.386%) |
| Processor latency P50 | 263 ms (262 ms – 264 ms) | 252 ms (251 ms – 253 ms) | 265 ms (265 ms – 266 ms) | 231 ms (230 ms – 231 ms) |
| Processor latency P95 | 475 ms (473 ms – 478 ms) | 462 ms (461 ms – 464 ms) | 484 ms (482 ms – 486 ms) | 447 ms (443 ms – 449 ms) |
| Attempts per request | 0.959 (0.959 – 0.960) | 0.959 (0.959 – 0.960) | 0.959 (0.959 – 0.960) | 0.960 (0.960 – 0.960) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) |
| Share of attempts: PSP A | 20.4% (19.9% – 20.7%) | 25.3% (24.7% – 25.8%) | 3.1% (2.9% – 3.4%) | 7.8% (7.5% – 8.2%) |
| Share of attempts: PSP B | 53.7% (53.5% – 53.9%) | 44.1% (44.0% – 44.3%) | 62.9% (62.7% – 63.1%) | 37.6% (37.3% – 37.9%) |
| Share of attempts: PSP C | 25.9% (25.7% – 26.2%) | 30.6% (30.3% – 31.2%) | 34.0% (33.9% – 34.2%) | 54.6% (54.5% – 54.7%) |

## Paired differences against `ec_old_pricing`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `ec_new_pricing` | first_attempt_auth_rate | −0.01 pp | −0.13 pp to +0.12 pp | +0.05 pp, −0.05 pp, −0.01 pp | no |
| `ec_new_pricing` | eventual_auth_rate | −0.00 pp | −0.17 pp to +0.16 pp | +0.07 pp, −0.06 pp, −0.01 pp | no |
| `ec_new_pricing` | request_auth_rate | −0.00 pp | −0.16 pp to +0.15 pp | +0.07 pp, −0.06 pp, −0.01 pp | no |
| `ec_new_pricing` | captured_volume | +$488.86 | −$8,637.18 to +$9,614.89 | +$4,263.75, −$3,073.91, +$276.73 | no |
| `ec_new_pricing` | estimated_fees | +$2,085.29 | +$1,876.18 to +$2,294.39 | +$2,164.54, +$2,094.38, +$1,996.94 | yes |
| `ec_new_pricing` | contribution_per_1000_requests | −$96.93 | −$229.32 to +$35.46 | −$44.27, −$150.83, −$95.70 | no |
| `ec_new_pricing` | effective_fee_rate | +0.13 pp | +0.10 pp to +0.15 pp | +0.12 pp, +0.14 pp, +0.12 pp | yes |
| `ec_new_pricing` | unknown_outcome_rate | −0.02 pp | −0.03 pp to −0.00 pp | −0.02 pp, −0.01 pp, −0.02 pp | yes |
| `ec_new_pricing` | latency_p50_ms | −11 ms | −12 ms to −9 ms | −11 ms, −10 ms, −11 ms | yes |
| `ec_new_pricing` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `lc_old_pricing` | first_attempt_auth_rate | −0.21 pp | −0.54 pp to +0.12 pp | −0.25 pp, −0.06 pp, −0.31 pp | no |
| `lc_old_pricing` | eventual_auth_rate | −0.19 pp | −0.46 pp to +0.08 pp | −0.26 pp, −0.07 pp, −0.25 pp | no |
| `lc_old_pricing` | request_auth_rate | −0.19 pp | −0.44 pp to +0.07 pp | −0.25 pp, −0.07 pp, −0.24 pp | no |
| `lc_old_pricing` | captured_volume | −$3,588.16 | −$12,946.04 to +$5,769.71 | −$2,861.42, −$237.74, −$7,665.33 | no |
| `lc_old_pricing` | estimated_fees | −$2,495.52 | −$2,658.72 to −$2,332.32 | −$2,421.85, −$2,548.00, −$2,516.72 | yes |
| `lc_old_pricing` | contribution_per_1000_requests | +$70.95 | −$70.24 to +$212.15 | +$78.17, +$123.83, +$10.86 | no |
| `lc_old_pricing` | effective_fee_rate | −0.14 pp | −0.17 pp to −0.11 pp | −0.14 pp, −0.16 pp, −0.13 pp | yes |
| `lc_old_pricing` | unknown_outcome_rate | +0.01 pp | −0.04 pp to +0.05 pp | −0.01 pp, −0.01 pp, +0.03 pp | no |
| `lc_old_pricing` | latency_p50_ms | +3 ms | −1 ms to +6 ms | +3 ms, +4 ms, +1 ms | no |
| `lc_old_pricing` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `lc_new_pricing` | first_attempt_auth_rate | −0.69 pp | −1.00 pp to −0.37 pp | −0.69 pp, −0.56 pp, −0.81 pp | yes |
| `lc_new_pricing` | eventual_auth_rate | −0.64 pp | −0.85 pp to −0.43 pp | −0.63 pp, −0.56 pp, −0.73 pp | yes |
| `lc_new_pricing` | request_auth_rate | −0.61 pp | −0.81 pp to −0.41 pp | −0.60 pp, −0.53 pp, −0.70 pp | yes |
| `lc_new_pricing` | captured_volume | −$10,324.64 | −$28,531.26 to +$7,881.98 | −$1,867.33, −$14,301.77, −$14,804.81 | no |
| `lc_new_pricing` | estimated_fees | −$484.37 | −$728.52 to −$240.22 | −$371.24, −$548.65, −$533.22 | yes |
| `lc_new_pricing` | contribution_per_1000_requests | −$130.65 | −$391.62 to +$130.32 | −$9.45, −$187.09, −$195.41 | no |
| `lc_new_pricing` | effective_fee_rate | −0.00 pp | −0.04 pp to +0.04 pp | −0.02 pp, +0.01 pp, +0.01 pp | no |
| `lc_new_pricing` | unknown_outcome_rate | −0.04 pp | −0.06 pp to −0.01 pp | −0.04 pp, −0.03 pp, −0.04 pp | yes |
| `lc_new_pricing` | latency_p50_ms | −32 ms | −34 ms to −30 ms | −31 ms, −32 ms, −33 ms | yes |
| `lc_new_pricing` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |

## Focus: After the change (from 2026-11-20)

| Arm | Payments | First-attempt auth | Eventual auth | Contribution per 1,000 payments | PSP A / B / C share |
| --- | --- | --- | --- | --- | --- |
| `ec_old_pricing` | 10443 | 92.31% | 92.52% | $20,553.13 | 20.2% / 53.7% / 26.0% |
| `ec_new_pricing` | 10443 | 92.30% | 92.51% | $20,367.49 | 29.6% / 35.3% / 35.1% |
| `lc_old_pricing` | 10443 | 92.13% | 92.34% | $20,641.55 | 3.1% / 62.8% / 34.0% |
| `lc_new_pricing` | 10443 | 91.22% | 91.49% | $20,255.45 | 12.1% / 14.5% / 73.4% |

## Caveats

- Both books are hypothetical. Comparing arms with different pricing measures the effect of the fee change, not of a strategy.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run c_pricing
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
  "scenario": "scenario.normal.v1",
  "pricing_book": "novacommerce.pricing.v1",
  "registry": "novacommerce.capabilities.v1",
  "breaker": "breaker.v1",
  "fx": "fx_synthetic_2026_11_v1",
  "world": "novacommerce.world.v2",
  "populations": {
    "1": "ac2ba2fe7ec49e3f179542bbc99e8187faa0e46c2ef09ff20de7deff75e8f485",
    "2": "39aadede152e2baca3082f32d7be63a06abd0ff7fcd3c5dc5f6c4d4fc1077dee",
    "3": "41505b1679763324d929930091b0ab22aa49eac6af8e29db9a408729b4425d02"
  },
  "method": {
    "comparison": "Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).",
    "common_random_numbers": "Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).",
    "contribution": "Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.",
    "naive_resubmission": "Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.",
    "evaluator_only": "True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.",
    "limits": "Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty."
  },
  "started_at": "2026-12-10T16:28:04.742Z",
  "finished_at": "2026-12-10T16:29:07.070Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `ec_old_pricing` | 5.2 s | 5.0 s | 5.3 s |
| `ec_new_pricing` | 5.0 s | 5.0 s | 5.2 s |
| `lc_old_pricing` | 5.5 s | 4.9 s | 5.0 s |
| `lc_new_pricing` | 5.0 s | 5.2 s | 5.2 s |
