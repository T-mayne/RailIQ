# B. Processor outage (PSP A, two hours)

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** During a full PSP A outage, what do failover and circuit breakers recover compared with no failover, and at what cost in failed attempts and latency?

- Experiment id: `exp_b_outage_8e30524f4979`
- Definition SHA-256: `8e30524f497902d73f98010e0522b3e2d3f4f38ad20ac13c901d3349f2e93ae8`
- Scenario: `psp_a_outage` (scenario.psp_a_outage.v1); pricing: novacommerce.pricing.v1
- Population: 20,000 requests per seed, from 2026-11-12T00:00:00.000Z over 1 day(s); seeds 1, 2, 3
- Baseline arm: `no_failover`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `no_failover` Static primary, no failover, no breaker | static_primary | 0 | off | smoothed | v1 |  |
| `failover_only` Static + failover, no breaker | static_failover | 1 | off | smoothed | v1 |  |
| `failover_breaker` Static + failover + breaker | static_failover | 1 | on | smoothed | v1 |  |
| `ec_breaker` Expected contribution + breaker | expected_contribution | 1 | on | smoothed | v1 |  |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `no_failover` | `failover_only` | `failover_breaker` | `ec_breaker` |
| --- | --- | --- | --- | --- |
| Requests authorized (any payment) | 80.20% (79.92% – 80.61%) | 88.14% (87.88% – 88.46%) | 88.13% (87.88% – 88.45%) | 88.32% (87.84% – 88.58%) |
| First-attempt authorization | 83.73% (83.46% – 84.01%) | 83.73% (83.46% – 84.01%) | 85.18% (83.46% – 88.37%) | 90.37% (89.88% – 90.77%) |
| Eventual authorization (eligible) | 83.73% (83.46% – 84.01%) | 92.02% (91.77% – 92.19%) | 92.01% (91.77% – 92.18%) | 92.21% (91.73% – 92.61%) |
| Contribution per 1,000 requests | $17,871.70 ($17,721.26 – $17,961.16) | $19,710.94 ($19,572.59 – $19,852.56) | $19,778.89 ($19,572.59 – $19,911.51) | $20,325.41 ($20,036.03 – $20,609.86) |
| Captured volume | $1,461,869.72 ($1,450,823.17 – $1,467,745.94) | $1,606,834.79 ($1,596,739.76 – $1,619,066.57) | $1,606,886.13 ($1,596,739.76 – $1,619,066.57) | $1,610,332.34 ($1,590,156.22 – $1,631,214.02) |
| Estimated fees (all attempts) | $81,126.90 ($80,821.84 – $81,670.12) | $87,831.64 ($87,256.09 – $88,668.74) | $86,488.10 ($83,225.48 – $88,668.74) | $76,591.45 ($76,281.10 – $77,166.98) |
| Effective fee rate (fees ÷ captured) | 5.55% (5.51% – 5.57%) | 5.47% (5.44% – 5.48%) | 5.38% (5.19% – 5.48%) | 4.76% (4.73% – 4.80%) |
| Unknown outcomes (of routed) | 0.165% (0.156% – 0.172%) | 0.179% (0.177% – 0.183%) | 0.171% (0.151% – 0.183%) | 0.195% (0.188% – 0.204%) |
| Technical error rate (attempts) | 9.312% (9.237% – 9.369%) | 8.557% (8.488% – 8.613%) | 7.167% (4.442% – 8.570%) | 2.335% (2.296% – 2.376%) |
| Processor latency P50 | 245 ms (244 ms – 245 ms) | 249 ms (248 ms – 250 ms) | 249 ms (248 ms – 250 ms) | 261 ms (260 ms – 262 ms) |
| Processor latency P95 | 417 ms (417 ms – 418 ms) | 429 ms (429 ms – 430 ms) | 430 ms (429 ms – 432 ms) | 472 ms (470 ms – 476 ms) |
| Attempts per request | 0.958 (0.957 – 0.960) | 1.044 (1.043 – 1.046) | 1.028 (1.000 – 1.043) | 0.977 (0.975 – 0.979) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) |
| Share of attempts: PSP A | 88.3% (88.1% – 88.5%) | 81.1% (80.9% – 81.2%) | 80.6% (79.9% – 81.2%) | 20.7% (20.5% – 20.8%) |
| Share of attempts: PSP B | 9.1% (8.9% – 9.4%) | 16.6% (16.4% – 16.8%) | 17.0% (16.6% – 17.6%) | 52.8% (52.6% – 53.1%) |
| Share of attempts: PSP C | 2.5% (2.5% – 2.6%) | 2.3% (2.3% – 2.4%) | 2.4% (2.3% – 2.5%) | 26.5% (26.4% – 26.6%) |

## Paired differences against `no_failover`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `failover_only` | first_attempt_auth_rate | +0.00 pp | +0.00 pp to +0.00 pp | +0.00 pp, +0.00 pp, +0.00 pp | no |
| `failover_only` | eventual_auth_rate | +8.29 pp | +8.05 pp to +8.53 pp | +8.18 pp, +8.37 pp, +8.31 pp | yes |
| `failover_only` | request_auth_rate | +7.94 pp | +7.74 pp to +8.14 pp | +7.85 pp, +8.01 pp, +7.96 pp | yes |
| `failover_only` | captured_volume | +$144,965.07 | +$127,870.75 to +$162,059.40 | +$137,658.00, +$151,320.63, +$145,916.59 | yes |
| `failover_only` | estimated_fees | +$6,704.74 | +$5,915.04 to +$7,494.44 | +$6,367.36, +$6,998.62, +$6,748.25 | yes |
| `failover_only` | contribution_per_1000_requests | +$1,839.24 | +$1,622.31 to +$2,056.17 | +$1,746.50, +$1,919.88, +$1,851.34 | yes |
| `failover_only` | effective_fee_rate | −0.08 pp | −0.10 pp to −0.07 pp | −0.08 pp, −0.09 pp, −0.09 pp | yes |
| `failover_only` | unknown_outcome_rate | +0.01 pp | −0.01 pp to +0.03 pp | +0.02 pp, +0.02 pp, +0.01 pp | no |
| `failover_only` | latency_p50_ms | +4 ms | +3 ms to +6 ms | +5 ms, +4 ms, +4 ms | yes |
| `failover_only` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `failover_breaker` | first_attempt_auth_rate | +1.45 pp | −4.80 pp to +7.71 pp | +4.36 pp, +0.00 pp, +0.00 pp | no |
| `failover_breaker` | eventual_auth_rate | +8.28 pp | +8.03 pp to +8.54 pp | +8.17 pp, +8.37 pp, +8.31 pp | yes |
| `failover_breaker` | request_auth_rate | +7.93 pp | +7.72 pp to +8.15 pp | +7.84 pp, +8.01 pp, +7.96 pp | yes |
| `failover_breaker` | captured_volume | +$145,016.41 | +$128,125.04 to +$161,907.79 | +$137,812.02, +$151,320.63, +$145,916.59 | yes |
| `failover_breaker` | estimated_fees | +$5,361.21 | −$1,153.34 to +$11,875.75 | +$2,336.75, +$6,998.62, +$6,748.25 | no |
| `failover_breaker` | contribution_per_1000_requests | +$1,907.19 | +$1,781.21 to +$2,033.16 | +$1,950.34, +$1,919.88, +$1,851.34 | yes |
| `failover_breaker` | effective_fee_rate | −0.17 pp | −0.51 pp to +0.18 pp | −0.33 pp, −0.09 pp, −0.09 pp | no |
| `failover_breaker` | unknown_outcome_rate | +0.01 pp | −0.02 pp to +0.03 pp | −0.00 pp, +0.02 pp, +0.01 pp | no |
| `failover_breaker` | latency_p50_ms | +4 ms | +3 ms to +6 ms | +5 ms, +4 ms, +4 ms | yes |
| `failover_breaker` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `ec_breaker` | first_attempt_auth_rate | +6.64 pp | +5.75 pp to +7.53 pp | +6.45 pp, +7.05 pp, +6.42 pp | yes |
| `ec_breaker` | eventual_auth_rate | +8.48 pp | +7.59 pp to +9.37 pp | +8.26 pp, +8.89 pp, +8.28 pp | yes |
| `ec_breaker` | request_auth_rate | +8.12 pp | +7.29 pp to +8.95 pp | +7.93 pp, +8.51 pp, +7.92 pp | yes |
| `ec_breaker` | captured_volume | +$148,462.62 | +$115,926.36 to +$180,998.87 | +$142,586.72, +$163,468.08, +$139,333.05 | yes |
| `ec_breaker` | estimated_fees | −$4,535.45 | −$4,691.03 to −$4,379.87 | −$4,607.63, −$4,503.14, −$4,495.58 | yes |
| `ec_breaker` | contribution_per_1000_requests | +$2,453.71 | +$1,968.20 to +$2,939.23 | +$2,369.18, +$2,677.18, +$2,314.78 | yes |
| `ec_breaker` | effective_fee_rate | −0.79 pp | −0.88 pp to −0.71 pp | −0.77 pp, −0.83 pp, −0.77 pp | yes |
| `ec_breaker` | unknown_outcome_rate | +0.03 pp | +0.01 pp to +0.05 pp | +0.03 pp, +0.04 pp, +0.02 pp | yes |
| `ec_breaker` | latency_p50_ms | +16 ms | +15 ms to +18 ms | +17 ms, +16 ms, +16 ms | yes |
| `ec_breaker` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |

## Focus: Outage window 14:00–16:00 UTC

| Arm | Payments | First-attempt auth | Eventual auth | Contribution per 1,000 payments | PSP A / B / C share |
| --- | --- | --- | --- | --- | --- |
| `no_failover` | 2120 | 12.05% | 12.05% | −$806.54 | 86.6% / 10.9% / 2.5% |
| `failover_only` | 2120 | 12.05% | 89.30% | $16,336.96 | 47.2% / 51.4% / 1.4% |
| `failover_breaker` | 2120 | 25.55% | 89.35% | $16,972.63 | 41.5% / 57.0% / 1.6% |
| `ec_breaker` | 2120 | 73.85% | 89.27% | $19,278.36 | 16.9% / 53.1% / 29.9% |

## Caveats

- The outage is total and starts instantly; real incidents degrade gradually, which breakers detect later.
- Expected contribution already prefers other processors for much traffic, so its gain is partly avoidance rather than recovery.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run b_outage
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
  "scenario": "scenario.psp_a_outage.v1",
  "pricing_book": "novacommerce.pricing.v1",
  "registry": "novacommerce.capabilities.v1",
  "breaker": "breaker.v1",
  "fx": "fx_synthetic_2026_11_v1",
  "world": "novacommerce.world.v2",
  "populations": {
    "1": "c663c6c2c3453264bbac641a104c05393baebff926b9b5503b606f6393a49518",
    "2": "a77ac15d2d444108e361e5a22b43bd8b614eafcb6d021573d209f1a3faa95e03",
    "3": "2f1bb0e9054313d4f78e50e0288381009ef3feb3855f857a76c77c1ced0aae9a"
  },
  "method": {
    "comparison": "Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).",
    "common_random_numbers": "Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).",
    "contribution": "Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.",
    "naive_resubmission": "Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.",
    "evaluator_only": "True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.",
    "limits": "Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty."
  },
  "started_at": "2026-12-10T16:25:46.244Z",
  "finished_at": "2026-12-10T16:26:47.828Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `no_failover` | 5.1 s | 4.5 s | 4.5 s |
| `failover_only` | 5.0 s | 5.1 s | 5.0 s |
| `failover_breaker` | 5.1 s | 5.1 s | 5.1 s |
| `ec_breaker` | 5.4 s | 5.2 s | 5.1 s |
