# D. Performance drift (UK Mastercard, frozen estimates)

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** When PSP B gets worse and PSP A better for UK Mastercard from 2026-11-15, how much does a router with frozen October estimates lose?

- Experiment id: `exp_d_drift_22c4c153e469`
- Definition SHA-256: `22c4c153e469a52b5b95456af79c66103dacce111d34647feb1e2b5b92019fcc`
- Scenario: `uk_mastercard_drift` (scenario.uk_mastercard_drift.v1); pricing: novacommerce.pricing.v1
- Population: 30,000 requests per seed, from 2026-11-08T00:00:00.000Z over 20 day(s); seeds 1, 2, 3
- Baseline arm: `static_failover`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `static_failover` Static primary + failover | static_failover | 1 | on | smoothed | v1 |  |
| `ec_frozen` Expected contribution, frozen estimates | expected_contribution | 1 | on | smoothed | v1 |  |
| `ha_frozen` Highest approval, frozen estimates | highest_approval | 1 | on | smoothed | v1 |  |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `static_failover` | `ec_frozen` | `ha_frozen` |
| --- | --- | --- | --- |
| Requests authorized (any payment) | 88.61% (88.20% – 88.87%) | 88.31% (88.09% – 88.49%) | 88.66% (88.20% – 89.05%) |
| First-attempt authorization | 92.44% (92.16% – 92.68%) | 91.99% (91.86% – 92.10%) | 92.43% (92.09% – 92.63%) |
| Eventual authorization (eligible) | 92.57% (92.25% – 92.81%) | 92.26% (92.14% – 92.38%) | 92.62% (92.25% – 92.83%) |
| Contribution per 1,000 requests | $20,169.13 ($20,066.35 – $20,279.28) | $20,356.93 ($20,238.00 – $20,550.55) | $20,296.55 ($20,187.83 – $20,431.96) |
| Captured volume | $2,424,129.51 ($2,412,530.39 – $2,439,612.43) | $2,414,452.37 ($2,401,107.93 – $2,438,258.79) | $2,424,574.07 ($2,412,247.32 – $2,442,370.39) |
| Estimated fees (all attempts) | $122,164.94 ($121,220.95 – $123,505.31) | $113,627.91 ($112,730.01 – $114,961.20) | $118,475.84 ($117,635.99 – $119,752.32) |
| Effective fee rate (fees ÷ captured) | 5.04% (5.01% – 5.06%) | 4.71% (4.69% – 4.71%) | 4.89% (4.86% – 4.90%) |
| Unknown outcomes (of routed) | 0.224% (0.220% – 0.230%) | 0.234% (0.233% – 0.237%) | 0.233% (0.222% – 0.247%) |
| Technical error rate (attempts) | 0.189% (0.174% – 0.201%) | 0.335% (0.295% – 0.358%) | 0.259% (0.244% – 0.270%) |
| Processor latency P50 | 245 ms (244 ms – 245 ms) | 262 ms (261 ms – 263 ms) | 257 ms (257 ms – 258 ms) |
| Processor latency P95 | 415 ms (413 ms – 417 ms) | 476 ms (475 ms – 477 ms) | 457 ms (455 ms – 459 ms) |
| Attempts per request | 0.959 (0.957 – 0.961) | 0.960 (0.959 – 0.962) | 0.959 (0.958 – 0.961) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) |
| Share of attempts: PSP A | 88.0% (87.9% – 88.1%) | 20.7% (20.6% – 20.9%) | 51.3% (51.1% – 51.5%) |
| Share of attempts: PSP B | 9.4% (9.3% – 9.5%) | 53.4% (53.2% – 53.6%) | 36.7% (36.6% – 36.9%) |
| Share of attempts: PSP C | 2.6% (2.5% – 2.6%) | 25.8% (25.7% – 26.1%) | 12.0% (11.9% – 12.3%) |

## Paired differences against `static_failover`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `ec_frozen` | first_attempt_auth_rate | −0.45 pp | −0.82 pp to −0.09 pp | −0.58 pp, −0.29 pp, −0.49 pp | yes |
| `ec_frozen` | eventual_auth_rate | −0.31 pp | −0.75 pp to +0.12 pp | −0.43 pp, −0.11 pp, −0.40 pp | no |
| `ec_frozen` | request_auth_rate | −0.30 pp | −0.72 pp to +0.12 pp | −0.41 pp, −0.11 pp, −0.39 pp | no |
| `ec_frozen` | captured_volume | −$9,677.14 | −$28,564.60 to +$9,210.31 | −$16,255.33, −$1,353.64, −$11,422.46 | no |
| `ec_frozen` | estimated_fees | −$8,537.03 | −$8,643.85 to −$8,430.22 | −$8,490.94, −$8,544.11, −$8,576.05 | yes |
| `ec_frozen` | contribution_per_1000_requests | +$187.80 | −$2.71 to +$378.30 | +$120.48, +$271.27, +$171.64 | no |
| `ec_frozen` | effective_fee_rate | −0.33 pp | −0.37 pp to −0.30 pp | −0.32 pp, −0.35 pp, −0.33 pp | yes |
| `ec_frozen` | unknown_outcome_rate | +0.01 pp | +0.00 pp to +0.02 pp | +0.01 pp, +0.01 pp, +0.01 pp | yes |
| `ec_frozen` | latency_p50_ms | +17 ms | +15 ms to +19 ms | +16 ms, +18 ms, +17 ms | yes |
| `ec_frozen` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `ha_frozen` | first_attempt_auth_rate | −0.01 pp | −0.32 pp to +0.29 pp | −0.10 pp, −0.07 pp, +0.13 pp | no |
| `ha_frozen` | eventual_auth_rate | +0.05 pp | −0.23 pp to +0.33 pp | −0.03 pp, +0.00 pp, +0.18 pp | no |
| `ha_frozen` | request_auth_rate | +0.05 pp | −0.22 pp to +0.32 pp | −0.03 pp, +0.00 pp, +0.17 pp | no |
| `ha_frozen` | captured_volume | +$444.56 | −$4,645.60 to +$5,534.71 | −$1,141.22, +$2,757.96, −$283.07 | no |
| `ha_frozen` | estimated_fees | −$3,689.11 | −$3,915.09 to −$3,463.12 | −$3,584.96, −$3,752.99, −$3,729.37 | yes |
| `ha_frozen` | contribution_per_1000_requests | +$127.42 | +$70.57 to +$184.26 | +$108.09, +$152.68, +$121.48 | yes |
| `ha_frozen` | effective_fee_rate | −0.15 pp | −0.17 pp to −0.14 pp | −0.15 pp, −0.16 pp, −0.15 pp | yes |
| `ha_frozen` | unknown_outcome_rate | +0.01 pp | −0.01 pp to +0.03 pp | +0.02 pp, +0.01 pp, +0.00 pp | no |
| `ha_frozen` | latency_p50_ms | +13 ms | +11 ms to +14 ms | +12 ms, +13 ms, +13 ms | yes |
| `ha_frozen` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |

## Focus: UK Mastercard after the drift

| Arm | Payments | First-attempt auth | Eventual auth | Contribution per 1,000 payments | PSP A / B / C share |
| --- | --- | --- | --- | --- | --- |
| `static_failover` | 2027 | 93.84% | 94.00% | $20,997.82 | 93.4% / 3.5% / 3.1% |
| `ec_frozen` | 2027 | 86.40% | 86.67% | $19,088.73 | 3.3% / 93.6% / 3.1% |
| `ha_frozen` | 2027 | 86.40% | 86.67% | $19,088.73 | 3.3% / 93.6% / 3.1% |

## Caveats

- No adaptive arm: rolling estimates and controlled exploration arrive in M10. This run measures the cost of NOT adapting.
- The drift magnitude (−8 pp for B, +4 pp for A) is an invented assumption.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run d_drift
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
  "scenario": "scenario.uk_mastercard_drift.v1",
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
  "started_at": "2026-12-10T16:29:07.167Z",
  "finished_at": "2026-12-10T16:30:24.512Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `static_failover` | 8.4 s | 8.4 s | 8.5 s |
| `ec_frozen` | 8.4 s | 8.4 s | 8.6 s |
| `ha_frozen` | 8.5 s | 8.9 s | 8.3 s |
