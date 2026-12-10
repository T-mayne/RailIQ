# F. Estimation method (smoothed vs raw averages vs no model)

> **Synthetic experiment.** Simulated processors, synthetic customers and invented
> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are
> not evidence about real processors or real merchants.

**Question.** Does hierarchical smoothing beat raw per-segment averages and a no-history fallback when many segments have little data?

- Experiment id: `exp_f_sparse_74c1fde66cec`
- Definition SHA-256: `74c1fde66cec6b8ee846a8983f831ee918b6da03a9eb0fa3d541a6709df416d7`
- Scenario: `normal` (scenario.normal.v1); pricing: novacommerce.pricing.v1
- Population: 20,000 requests per seed, from 2026-11-02T00:00:00.000Z over 7 day(s); seeds 1, 2, 3
- Baseline arm: `ec_smoothed`; margin 30%
- Software: `c651eeeb03e5` (uncommitted changes); model `hbb_04e94248072a`

## Arms

| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `ec_smoothed` Expected contribution, smoothed estimates | expected_contribution | 1 | on | smoothed | v1 |  |
| `ec_raw` Expected contribution, raw averages | expected_contribution | 1 | on | raw | v1 |  |
| `ec_none` Expected contribution, no model (fallback probability) | expected_contribution | 1 | on | none | v1 |  |
| `ha_raw` Highest approval, raw averages | highest_approval | 1 | on | raw | v1 |  |

## Results (mean over seeds; range across seeds in brackets)

| Metric | `ec_smoothed` | `ec_raw` | `ec_none` | `ha_raw` |
| --- | --- | --- | --- | --- |
| Requests authorized (any payment) | 88.66% (88.44% – 88.78%) | 88.64% (88.47% – 88.81%) | 88.34% (88.02% – 88.54%) | 88.67% (88.45% – 88.85%) |
| First-attempt authorization | 92.61% (92.44% – 92.70%) | 92.59% (92.46% – 92.78%) | 92.24% (91.98% – 92.46%) | 92.64% (92.48% – 92.83%) |
| Eventual authorization (eligible) | 92.83% (92.69% – 92.91%) | 92.80% (92.72% – 92.93%) | 92.49% (92.25% – 92.64%) | 92.84% (92.71% – 92.97%) |
| Contribution per 1,000 requests | $20,392.34 ($20,245.39 – $20,579.45) | $20,368.28 ($20,205.73 – $20,527.83) | $20,448.16 ($20,242.14 – $20,628.20) | $20,338.92 ($20,185.62 – $20,508.76) |
| Captured volume | $1,610,710.85 ($1,599,847.12 – $1,626,399.54) | $1,612,018.51 ($1,599,944.83 – $1,625,994.90) | $1,606,224.53 ($1,591,340.46 – $1,621,272.14) | $1,613,440.37 ($1,601,846.21 – $1,627,988.23) |
| Estimated fees (all attempts) | $75,366.42 ($74,722.07 – $76,330.86) | $76,239.88 ($75,608.93 – $77,241.93) | $72,904.11 ($72,335.37 – $73,817.68) | $77,253.70 ($76,698.42 – $78,221.23) |
| Effective fee rate (fees ÷ captured) | 4.68% (4.65% – 4.69%) | 4.73% (4.70% – 4.75%) | 4.54% (4.50% – 4.56%) | 4.79% (4.76% – 4.80%) |
| Unknown outcomes (of routed) | 0.222% (0.209% – 0.231%) | 0.229% (0.209% – 0.246%) | 0.229% (0.225% – 0.235%) | 0.225% (0.204% – 0.246%) |
| Technical error rate (attempts) | 0.289% (0.240% – 0.324%) | 0.291% (0.230% – 0.334%) | 0.322% (0.251% – 0.396%) | 0.272% (0.225% – 0.308%) |
| Processor latency P50 | 263 ms (262 ms – 263 ms) | 256 ms (255 ms – 256 ms) | 265 ms (265 ms – 266 ms) | 255 ms (254 ms – 256 ms) |
| Processor latency P95 | 477 ms (475 ms – 478 ms) | 467 ms (465 ms – 470 ms) | 487 ms (484 ms – 491 ms) | 462 ms (461 ms – 465 ms) |
| Attempts per request | 0.958 (0.957 – 0.958) | 0.958 (0.957 – 0.958) | 0.958 (0.957 – 0.959) | 0.957 (0.957 – 0.958) |
| Resubmitted payments (naive only) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) | 0 (0 – 0) |
| True duplicate authorizations (evaluator) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) | 0.0 (0.0 – 0.0) |
| Share of attempts: PSP A | 20.9% (20.5% – 21.1%) | 28.5% (28.2% – 28.7%) | 3.3% (3.3% – 3.4%) | 37.1% (36.9% – 37.4%) |
| Share of attempts: PSP B | 53.5% (53.3% – 53.6%) | 45.3% (45.1% – 45.4%) | 62.7% (62.7% – 62.8%) | 41.4% (41.2% – 41.6%) |
| Share of attempts: PSP C | 25.7% (25.2% – 26.2%) | 26.2% (26.0% – 26.7%) | 34.0% (33.9% – 34.0%) | 21.5% (21.2% – 21.9%) |

## Paired differences against `ec_smoothed`

Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.

| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |
| --- | --- | --- | --- | --- | --- |
| `ec_raw` | first_attempt_auth_rate | −0.02 pp | −0.32 pp to +0.28 pp | +0.07 pp, +0.03 pp, −0.16 pp | no |
| `ec_raw` | eventual_auth_rate | −0.02 pp | −0.29 pp to +0.24 pp | +0.05 pp, +0.03 pp, −0.15 pp | no |
| `ec_raw` | request_auth_rate | −0.02 pp | −0.28 pp to +0.23 pp | +0.04 pp, +0.03 pp, −0.14 pp | no |
| `ec_raw` | captured_volume | +$1,307.66 | −$5,010.44 to +$7,625.75 | +$4,229.90, +$97.71, −$404.64 | no |
| `ec_raw` | estimated_fees | +$873.46 | +$759.68 to +$987.24 | +$886.86, +$822.46, +$911.07 | yes |
| `ec_raw` | contribution_per_1000_requests | −$24.06 | −$118.11 to +$69.99 | +$19.11, −$39.66, −$51.62 | no |
| `ec_raw` | effective_fee_rate | +0.05 pp | +0.03 pp to +0.07 pp | +0.04 pp, +0.05 pp, +0.06 pp | yes |
| `ec_raw` | unknown_outcome_rate | +0.01 pp | −0.06 pp to +0.07 pp | −0.02 pp, +0.00 pp, +0.04 pp | no |
| `ec_raw` | latency_p50_ms | −7 ms | −7 ms to −7 ms | −7 ms, −7 ms, −7 ms | yes |
| `ec_raw` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `ec_none` | first_attempt_auth_rate | −0.37 pp | −0.64 pp to −0.09 pp | −0.25 pp, −0.46 pp, −0.40 pp | yes |
| `ec_none` | eventual_auth_rate | −0.34 pp | −0.59 pp to −0.09 pp | −0.24 pp, −0.44 pp, −0.33 pp | yes |
| `ec_none` | request_auth_rate | −0.32 pp | −0.56 pp to −0.09 pp | −0.23 pp, −0.42 pp, −0.31 pp | yes |
| `ec_none` | captured_volume | −$4,486.32 | −$15,358.39 to +$6,385.76 | +$175.11, −$8,506.66, −$5,127.40 | no |
| `ec_none` | estimated_fees | −$2,462.30 | −$2,628.18 to −$2,296.43 | −$2,386.70, −$2,487.03, −$2,513.18 | yes |
| `ec_none` | contribution_per_1000_requests | +$55.82 | −$100.45 to +$212.09 | +$121.96, −$3.25, +$48.75 | no |
| `ec_none` | effective_fee_rate | −0.14 pp | −0.16 pp to −0.12 pp | −0.15 pp, −0.13 pp, −0.14 pp | yes |
| `ec_none` | unknown_outcome_rate | +0.01 pp | −0.02 pp to +0.03 pp | +0.01 pp, −0.01 pp, +0.02 pp | no |
| `ec_none` | latency_p50_ms | +3 ms | +1 ms to +4 ms | +3 ms, +2 ms, +3 ms | yes |
| `ec_none` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |
| `ha_raw` | first_attempt_auth_rate | +0.03 pp | −0.22 pp to +0.28 pp | +0.13 pp, +0.04 pp, −0.07 pp | no |
| `ha_raw` | eventual_auth_rate | +0.01 pp | −0.21 pp to +0.22 pp | +0.09 pp, +0.02 pp, −0.08 pp | no |
| `ha_raw` | request_auth_rate | +0.01 pp | −0.20 pp to +0.21 pp | +0.08 pp, +0.01 pp, −0.08 pp | no |
| `ha_raw` | captured_volume | +$2,729.52 | −$1,328.63 to +$6,787.67 | +$4,600.77, +$1,999.09, +$1,588.69 | no |
| `ha_raw` | estimated_fees | +$1,887.28 | +$1,662.08 to +$2,112.49 | +$1,976.35, +$1,795.13, +$1,890.37 | yes |
| `ha_raw` | contribution_per_1000_requests | −$53.42 | −$106.01 to −$0.83 | −$29.81, −$59.77, −$70.69 | yes |
| `ha_raw` | effective_fee_rate | +0.11 pp | +0.10 pp to +0.12 pp | +0.11 pp, +0.11 pp, +0.11 pp | yes |
| `ha_raw` | unknown_outcome_rate | +0.00 pp | −0.07 pp to +0.08 pp | −0.02 pp, −0.01 pp, +0.04 pp | no |
| `ha_raw` | latency_p50_ms | −7 ms | −9 ms to −6 ms | −8 ms, −7 ms, −7 ms | yes |
| `ha_raw` | true_duplicate_requests | +0.0 | +0.0 to +0.0 | +0.0, +0.0, +0.0 | no |

## Caveats

- The machine-learning arm arrives in M9.
- With no model every route has the same probability, so expected contribution reduces to least cost: a legitimate result if it wins.
- **comparison:** Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).
- **common random numbers:** Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).
- **contribution:** Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.
- **naive resubmission:** Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.
- **evaluator only:** True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.
- **limits:** Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty.

## Reproduce

```bash
npm run experiment -- run f_sparse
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
    "1": "dbb4872deb22669915226fe732916304f2926548fa0f23e764e2a84795bfec93",
    "2": "427bd0a5ba45eaa9a0a17829a7f21742ec3e7ed8b0bd4f8d0259aaee8cd87b6a",
    "3": "d81f83b62061f890ad966e006464817288513a467db8b9e80108bc8a497731c6"
  },
  "method": {
    "comparison": "Paired by seed: each arm runs the same population and hidden outcomes; difference = arm − baseline per seed; mean with a two-sided 95% Student-t interval over seeds (none with one seed).",
    "common_random_numbers": "Arms reuse the population's payment ids; every hidden draw is keyed by (seed, payment id[, processor]) (ADR-041).",
    "contribution": "Contribution = captured volume × margin − all estimated attempt fees (successful and failed), USD at the synthetic FX snapshot; per 1,000 population requests.",
    "naive_resubmission": "Simulated-only: a failed or unknown payment is resubmitted once as a new payment that shares the original's issuer condition; route outcome, technical errors and latency are fresh draws.",
    "evaluator_only": "True duplicates are counted from simulated processor state (approved authorizations per request) after the arm finishes; the router never sees them.",
    "limits": "Synthetic world with invented magnitudes; intervals cover seed-to-seed variation of that world only, not real-world uncertainty."
  },
  "started_at": "2026-12-10T16:32:04.881Z",
  "finished_at": "2026-12-10T16:33:09.446Z"
}
```

## Wall time per arm and seed

| Arm | seed 1 | seed 2 | seed 3 |
| --- | --- | --- | --- |
| `ec_smoothed` | 5.3 s | 5.3 s | 5.5 s |
| `ec_raw` | 5.2 s | 5.4 s | 5.3 s |
| `ec_none` | 5.5 s | 5.1 s | 5.2 s |
| `ha_raw` | 5.4 s | 5.4 s | 5.3 s |
