# A. Baseline strategy comparison

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** Under normal conditions, how do the five routing strategies compare on authorization, fees and contribution, with the same retry policy and breakers?

- Experiment id: `exp_a_baseline_eef38d07360d`
- Definition SHA-256: `eef38d07360dde873b432a8f44a04d13bf11770891f871f8dd3e0b6f3dc6a076`
- Scenario: `normal` (scenario.normal.v1); pricing: novacommerce.pricing.v1
- Population: 100,000 requests per seed, from 2026-11-02T00:00:00.000Z over 7 day(s); seeds 1, 2, 3
- Baseline arm: `static_failover`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `static_failover` Static primary + basic failover | static_failover | 1 | on | smoothed | v1 |  |
| `round_robin` Round robin | round_robin | 1 | on | smoothed | v1 |  |
| `least_cost` Least cost | least_cost | 1 | on | smoothed | v1 |  |
| `highest_approval` Highest predicted approval | highest_approval | 1 | on | smoothed | v1 |  |
| `expected_contribution` Expected contribution | expected_contribution | 1 | on | smoothed | v1 |  |
| `static_no_failover` Static primary, no failover (reported separately) | static_primary | 0 | on | smoothed | v1 |  |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `static_failover` | `round_robin` | `least_cost` | `highest_approval` | `expected_contribution` | `static_no_failover` |
| --- | --- | --- | --- | --- | --- | --- |
| Requests authorized (any payment) | 88.27% (88.06% – 88.42%) | 88.01% (88.00% – 88.02%) | 88.43% (88.24% – 88.52%) | 88.99% (88.83% – 89.10%) | 88.62% (88.45% – 88.71%) | 88.12% (87.92% – 88.28%) |
| First-attempt authorization | 92.13% (91.87% – 92.33%) | 91.79% (91.75% – 91.81%) | 92.20% (92.05% – 92.31%) | 92.85% (92.64% – 92.98%) | 92.42% (92.29% – 92.50%) | 92.13% (91.87% – 92.33%) |
| Eventual authorization (eligible) | 92.29% (92.01% – 92.48%) | 92.02% (91.97% – 92.05%) | 92.46% (92.30% – 92.58%) | 93.05% (92.81% – 93.19%) | 92.65% (92.52% – 92.76%) | 92.13% (91.87% – 92.33%) |
| Contribution per 1,000 requests | $20,104.19 ($19,911.40 – $20,219.91) | $20,270.48 ($20,152.73 – $20,334.40) | $20,560.21 ($20,473.81 – $20,606.93) | $20,425.47 ($20,266.90 – $20,525.10) | $20,477.89 ($20,368.89 – $20,555.39) | $20,068.45 ($19,876.58 – $20,190.06) |
| Captured volume | $8,056,531.45 ($7,989,322.67 – $8,094,477.59) | $8,041,562.24 ($7,999,639.17 – $8,065,678.75) | $8,070,483.32 ($8,038,740.60 – $8,086,373.92) | $8,122,438.29 ($8,066,287.90 – $8,159,097.47) | $8,085,189.22 ($8,045,756.81 – $8,111,202.29) | $8,042,551.46 ($7,975,881.39 – $8,082,481.22) |
| Estimated fees (all attempts) | $406,540.94 ($405,657.27 – $407,613.56) | $385,421.07 ($384,618.69 – $386,264.13) | $365,124.33 ($364,240.77 – $365,924.96) | $394,184.76 ($393,196.31 – $395,218.81) | $377,767.52 ($376,838.40 – $378,642.59) | $405,920.70 ($405,106.21 – $406,917.05) |
| Effective fee rate (fees ÷ captured) | 5.05% (5.02% – 5.08%) | 4.79% (4.78% – 4.81%) | 4.52% (4.52% – 4.53%) | 4.85% (4.84% – 4.87%) | 4.67% (4.66% – 4.68%) | 5.05% (5.02% – 5.08%) |
| Unknown outcomes (of routed) | 0.216% (0.209% – 0.225%) | 0.220% (0.214% – 0.229%) | 0.239% (0.228% – 0.254%) | 0.235% (0.222% – 0.258%) | 0.242% (0.226% – 0.265%) | 0.215% (0.209% – 0.225%) |
| Technical error rate (attempts) | 0.222% (0.208% – 0.237%) | 0.309% (0.288% – 0.334%) | 0.325% (0.304% – 0.364%) | 0.265% (0.242% – 0.281%) | 0.312% (0.296% – 0.341%) | 0.221% (0.207% – 0.236%) |
| Processor latency P50 | 245 ms (244 ms – 245 ms) | 252 ms (251 ms – 252 ms) | 265 ms (265 ms – 265 ms) | 257 ms (257 ms – 258 ms) | 262 ms (262 ms – 263 ms) | 244 ms (244 ms – 245 ms) |
| Processor latency P95 | 416 ms (415 ms – 417 ms) | 457 ms (456 ms – 459 ms) | 483 ms (481 ms – 484 ms) | 456 ms (455 ms – 458 ms) | 474 ms (473 ms – 476 ms) | 416 ms (415 ms – 417 ms) |
| Attempts per request | 0.958 (0.958 – 0.959) | 0.959 (0.959 – 0.959) | 0.959 (0.959 – 0.960) | 0.958 (0.958 – 0.959) | 0.959 (0.958 – 0.959) | 0.956 (0.956 – 0.957) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) |
| Share of attempts: PSP A | 88.1% (88.1% – 88.2%) | 33.9% (33.8% – 34.0%) | 3.3% (3.2% – 3.4%) | 51.2% (51.1% – 51.3%) | 20.9% (20.8% – 20.9%) | 88.3% (88.2% – 88.4%) |
| Share of attempts: PSP B | 9.3% (9.1% – 9.4%) | 39.7% (39.5% – 39.9%) | 62.6% (62.5% – 62.7%) | 36.6% (36.5% – 36.6%) | 53.4% (53.2% – 53.5%) | 9.1% (9.0% – 9.2%) |
| Share of attempts: PSP C | 2.6% (2.6% – 2.6%) | 26.4% (26.2% – 26.6%) | 34.1% (34.0% – 34.3%) | 12.2% (12.2% – 12.3%) | 25.8% (25.6% – 25.9%) | 2.6% (2.6% – 2.6%) |

## Paired differences against `static_failover`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `round_robin` | first_attempt_auth_rate | −0.34 pp | −0.85 pp to +0.17 pp | −0.53 pp, −0.12 pp, −0.38 pp | no |
| `round_robin` | eventual_auth_rate | −0.26 pp | −0.76 pp to +0.23 pp | −0.43 pp, −0.04 pp, −0.32 pp | no |
| `round_robin` | request_auth_rate | −0.25 pp | −0.73 pp to +0.22 pp | −0.41 pp, −0.04 pp, −0.30 pp | no |
| `round_robin` | captured_volume | −$14,969.21 | −$72,471.09 to +$42,532.68 | −$35,108.78, +$10,316.50, −$20,115.34 | no |
| `round_robin` | estimated_fees | −$21,119.86 | −$21,620.74 to −$20,618.99 | −$20,971.58, −$21,038.58, −$21,349.43 | yes |
| `round_robin` | contribution_per_1000_requests | +$166.29 | −$6.15 to +$338.74 | +$104.39, +$241.34, +$153.15 | no |
| `round_robin` | effective_fee_rate | −0.25 pp | −0.29 pp to −0.21 pp | −0.24 pp, −0.27 pp, −0.25 pp | yes |
| `round_robin` | unknown_outcome_rate | +0.00 pp | −0.02 pp to +0.03 pp | +0.02 pp, −0.01 pp, +0.01 pp | no |
| `round_robin` | latency_p50_ms | +7 ms | +7 ms to +7 ms | +7 ms, +7 ms, +7 ms | yes |
| `round_robin` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `least_cost` | first_attempt_auth_rate | +0.08 pp | −0.62 pp to +0.77 pp | −0.02 pp, +0.39 pp, −0.14 pp | no |
| `least_cost` | eventual_auth_rate | +0.17 pp | −0.53 pp to +0.87 pp | +0.10 pp, +0.48 pp, −0.07 pp | no |
| `least_cost` | request_auth_rate | +0.16 pp | −0.50 pp to +0.83 pp | +0.10 pp, +0.46 pp, −0.07 pp | no |
| `least_cost` | captured_volume | +$13,951.87 | −$63,118.68 to +$91,022.41 | −$8,142.16, +$49,417.93, +$579.83 | no |
| `least_cost` | estimated_fees | −$41,416.61 | −$42,092.20 to −$40,741.02 | −$41,144.72, −$41,416.50, −$41,688.60 | yes |
| `least_cost` | contribution_per_1000_requests | +$456.02 | +$223.77 to +$688.28 | +$387.02, +$562.42, +$418.63 | yes |
| `least_cost` | effective_fee_rate | −0.52 pp | −0.58 pp to −0.47 pp | −0.50 pp, −0.55 pp, −0.52 pp | yes |
| `least_cost` | unknown_outcome_rate | +0.02 pp | +0.00 pp to +0.04 pp | +0.01 pp, +0.03 pp, +0.03 pp | yes |
| `least_cost` | latency_p50_ms | +20 ms | +19 ms to +22 ms | +20 ms, +21 ms, +20 ms | yes |
| `least_cost` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `highest_approval` | first_attempt_auth_rate | +0.72 pp | +0.49 pp to +0.96 pp | +0.61 pp, +0.77 pp, +0.79 pp | yes |
| `highest_approval` | eventual_auth_rate | +0.76 pp | +0.54 pp to +0.98 pp | +0.66 pp, +0.80 pp, +0.83 pp | yes |
| `highest_approval` | request_auth_rate | +0.73 pp | +0.52 pp to +0.94 pp | +0.63 pp, +0.77 pp, +0.79 pp | yes |
| `highest_approval` | captured_volume | +$65,906.84 | +$25,941.38 to +$105,872.30 | +$47,451.92, +$76,965.23, +$73,303.38 | yes |
| `highest_approval` | estimated_fees | −$12,356.18 | −$12,675.37 to −$12,036.99 | −$12,212.83, −$12,460.96, −$12,394.75 | yes |
| `highest_approval` | contribution_per_1000_requests | +$321.28 | +$198.23 to +$444.34 | +$264.48, +$355.51, +$343.86 | yes |
| `highest_approval` | effective_fee_rate | −0.19 pp | −0.22 pp to −0.16 pp | −0.18 pp, −0.20 pp, −0.20 pp | yes |
| `highest_approval` | unknown_outcome_rate | +0.02 pp | −0.01 pp to +0.05 pp | +0.01 pp, +0.03 pp, +0.01 pp | no |
| `highest_approval` | latency_p50_ms | +13 ms | +11 ms to +14 ms | +13 ms, +13 ms, +12 ms | yes |
| `highest_approval` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `expected_contribution` | first_attempt_auth_rate | +0.29 pp | −0.38 pp to +0.95 pp | +0.17 pp, +0.59 pp, +0.10 pp | no |
| `expected_contribution` | eventual_auth_rate | +0.37 pp | −0.31 pp to +1.05 pp | +0.28 pp, +0.67 pp, +0.15 pp | no |
| `expected_contribution` | request_auth_rate | +0.35 pp | −0.30 pp to +1.00 pp | +0.27 pp, +0.65 pp, +0.14 pp | no |
| `expected_contribution` | captured_volume | +$28,657.77 | −$31,300.15 to +$88,615.69 | +$16,724.70, +$56,434.14, +$12,814.47 | no |
| `expected_contribution` | estimated_fees | −$28,773.41 | −$29,329.35 to −$28,217.48 | −$28,530.40, −$28,818.87, −$28,970.97 | yes |
| `expected_contribution` | contribution_per_1000_requests | +$373.71 | +$193.22 to +$554.20 | +$335.48, +$457.49, +$328.15 | yes |
| `expected_contribution` | effective_fee_rate | −0.37 pp | −0.42 pp to −0.33 pp | −0.36 pp, −0.39 pp, −0.37 pp | yes |
| `expected_contribution` | unknown_outcome_rate | +0.03 pp | −0.01 pp to +0.06 pp | +0.01 pp, +0.04 pp, +0.03 pp | no |
| `expected_contribution` | latency_p50_ms | +18 ms | +16 ms to +19 ms | +18 ms, +18 ms, +17 ms | yes |
| `expected_contribution` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `static_no_failover` | first_attempt_auth_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `static_no_failover` | eventual_auth_rate | −0.16 pp | −0.20 pp to −0.11 pp | −0.15 pp, −0.14 pp, −0.18 pp | yes |
| `static_no_failover` | request_auth_rate | −0.15 pp | −0.19 pp to −0.11 pp | −0.14 pp, −0.14 pp, −0.17 pp | yes |
| `static_no_failover` | captured_volume | −$13,979.99 | −$19,695.87 to −$8,264.10 | −$11,996.37, −$13,441.28, −$16,502.31 | yes |
| `static_no_failover` | estimated_fees | −$620.23 | −$801.55 to −$438.91 | −$613.13, −$551.06, −$696.51 | yes |
| `static_no_failover` | contribution_per_1000_requests | −$35.74 | −$51.62 to −$19.86 | −$29.86, −$34.81, −$42.54 | yes |
| `static_no_failover` | effective_fee_rate | +0.00 pp | −0.00 pp to +0.00 pp | −0.00 pp, +0.00 pp, +0.00 pp | no |
| `static_no_failover` | unknown_outcome_rate | −0.00 pp | −0.00 pp to +0.00 pp | −0.00 pp, +0.00 pp, +0.00 pp | no |
| `static_no_failover` | latency_p50_ms | −0 ms | −2 ms to +1 ms | −1 ms, +0 ms, +0 ms | no |
| `static_no_failover` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |

## Caveats

- The approval estimator was trained on October bootstrap data from the same synthetic world, so predicted-approval strategies have an informational advantage that a real deployment would have to earn.
- Processor approval differences and fees are invented magnitudes; a ranking here says nothing about real processors.
- Contribution uses a 30% margin on captured volume; with a different margin the ranking between least cost and approval-seeking strategies can change.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run a_baseline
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
    "1": "0482041aa2caa32f5d60cb08b870fa3f4ccac6ac2476981bfa7a775e798b2c86",
    "2": "f077623fabf21c4cfc25f1bd350d67725d6290da4f3b804843fc573e53f6c5c1",
    "3": "695e1fcac08058dc002ed32f0a9a7179ccaec51e00fec3391f6c06a6e296b2a3"
  },
  "method": {
    "comparison": "Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).",
    "common_random_numbers": "Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).",
    "contribution": "Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.",
    "naive_resubmission": "Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.",
    "evaluator_only": "True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.",
    "limits": "Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty."
  },
  "started_at": "2026-12-10T16:14:08.949Z",
  "finished_at": "2026-12-10T16:25:45.757Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `static_failover` | 40.7 s | 35.8 s | 36.6 s |
| `round_robin` | 35.0 s | 45.5 s | 37.8 s |
| `least_cost` | 33.0 s | 54.2 s | 36.5 s |
| `highest_approval` | 33.9 s | 43.8 s | 35.9 s |
| `expected_contribution` | 43.5 s | 38.1 s | 33.5 s |
| `static_no_failover` | 40.4 s | 35.7 s | 31.8 s |
