# RailIQ — Experiment Methodology

Source: [spec](spec/MASTER_SPEC.md) §15–18. **Status: design (implementation M8, ML M9–M10).**
No experiment results exist yet; none may be quoted until produced by a reproducible run.

## 1. Principles

- Compare strategies on **identical** held-out payment populations, identical underlying
  potential outcomes, market conditions, pricing and outages.
- Shared exogenous world outcomes come from seed-derived draws keyed by
  `(seed, payment_id, provider_id)` (implemented in M1, tested for order-independence), so a
  strategy's execution order cannot change outcomes.
- Each arm starts from reset state with its own learning history.
- The router never sees unchosen outcomes; only the evaluator may read hidden potential outcomes.
- Common virtual clock; no real API calls.
- Record: configuration, software version (git SHA), model version, dataset hash, seeds,
  scenario version, run status, outputs, exports → **reproducibility manifest**.
- Negative results and "RailIQ loses" scenarios are retained and reported.

## 2. Scenarios (required)

| ID  | Name                         | Arms / comparison                                                                                                                                     | Key metrics                                                                               |
| --- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A   | Baseline strategy comparison | static+basic failover, round robin, least cost, highest approval, expected contribution; no-failover static separately; matched retry policy          | first/eventual auth, captured volume, fees, contribution/1,000, latency, risk, duplicates |
| B   | Processor outage             | static/no-failover, basic failover, circuit breaker; incl. all-provider and regional incidents                                                        | detection time, redirection, recovery, pending states, recovered outcomes                 |
| C   | Pricing change               | fee increase, contractual/FX surcharge                                                                                                                | ranking change, contribution; historical pricing preserved                                |
| D   | Performance drift            | frozen estimates vs adaptive exploration                                                                                                              | adaptation time, exploration cost, contribution                                           |
| E   | Retry optimization           | no retry, safe eligible retry, naive (simulation-only) retry                                                                                          | recovery, excess attempts, fees, duplicate risk                                           |
| F   | Sparse/new markets           | raw averages, smoothed hierarchy, ML; plus identical-approval-lower-cost, poor calibration, hidden common failure, restricted currency, missing model | calibration, fallback behaviour, contribution                                             |

## 3. Statistics

- Repeated seeds (≥ 10 for reference runs); paired by seed across arms.
- Report mean and 95% CI of paired differences (paired-seed t or percentile bootstrap over
  seeds); for single large runs, clustered bootstrap by customer/day. Method stated in each report.
- Report sample sizes for every segment; no causal claims from observational differences.
- Separate authorization uplift from contribution uplift; least-cost winning under similar
  approval is a valid finding.

## 4. Metric definitions (shared with analytics, §17)

- Payment requests = distinct canonical payments.
- First-attempt authorization = payments approved on first attempt / payments with a first attempt (also per request).
- Eventual authorization = unique authorized payments / eligible requests (no-route reported separately).
- Attempt approval = approved attempts / submitted attempts.
- Retry recovery = recovered unique payments / unique payments retried.
- Duplicate authorization = payments with unintended multiple successful authorizations / requests (attempted, prevented, actual tracked separately).
- Processing fees = all success + failure fees under the configured model; effective fee rate = fees / captured volume (common currency).
- Merchant contribution = captured value × margin − fees − modeled losses; incremental = strategy − baseline; north star = incremental / requests × 1,000.
- Unknown/pending are reported as their own counts and volumes, never silently excluded.

## 5. ML evaluation (M9)

Chronological 70/15/15 split keeping all attempts of a payment together; point-in-time
aggregate features; no post-decision features (decline reason, actual latency, capture…).
Report log loss, Brier, ROC-AUC, reliability diagram, segment metrics, economic uplift in
held-out simulation; tune on validation only; evaluate once on test. Compare to historical and
provider-baseline estimators. Do not activate a worse model.

## 6. Scale

100,000-request runs execute locally via a deterministic CLI and publish manifests; the web
demo runs small bounded jobs with persisted state, progress and cancellation.
