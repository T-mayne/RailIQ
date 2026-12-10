# RailIQ — Routing Engine, Pricing and Retry Specification

Source: [spec](spec/MASTER_SPEC.md) §10–13, §16. **Status: design only — implementation M4–M5
(V1), M9–M10 (V2), V3 bandit.** Worked numbers below are the spec's hypothetical examples and
will become unit-test fixtures.

## 1. Decision sequence

1. Validate request, credential, operation, amount/currency, active policy; resolve immutable
   policy and pricing versions.
2. Build eligible set from the capability registry, account constraints, credential
   compatibility, authentication and mandatory safety rules; record exclusions with reason
   codes. Apply health/circuit-breaker eligibility **before** scoring.
3. For each eligible candidate: approval estimate + evidence, fee breakdown, failure cost,
   recent latency/health, contract constraints, reporting-currency conversion. Safe documented
   fallback if the predictor is unavailable.
4. Apply strategy; deterministic tie-break; persist full candidate list, versions and
   selection propensity; reserve the attempt atomically; call **only** the selected provider.
5. Normalize result; persist outcome, latency, events; handle pending/unknown; eligible retry
   without revealing any hidden outcomes; update observation history.

No eligible route → `NO_ELIGIBLE_ROUTE`, no authorization issued.

## 2. Capability registry (M4)

Per merchant provider account: active, currencies, networks, credential/token types, acquiring
regions, min/max amount, transaction/channel types, authentication and capture capabilities,
contract restrictions, health. Global provider capability ≠ merchant-account enablement.
Example: EUR 150 Visa → A and B eligible, C excluded (`currency_not_enabled`). Hypothetical
coverage matrix: USD/EUR/GBP all; BRL A/B; INR B only; GHS none (Ghana experiments use
scenario-specific alternative configurations).

## 3. Approval estimation (M4)

Bootstrap: 30,000 seeded requests allocated ~34/33/33% across eligible providers, stratified;
only observed attempts are stored, with allocation probability and pre-decision metadata.
Target: P(approval | submitted eligible attempt). Technical failures and unresolved labels are
tracked separately and documented; they are not silently dropped from denominators.

Hierarchical estimator with beta-binomial smoothing:
`issuer+country+network+funding+PSP → country+network+PSP → region+PSP → PSP baseline → merchant fallback`,
`p̂ = (s + α)/(n + α + β)` with prior from the parent level; prior strength and thresholds chosen
on validation data. Output: probability, n, window, fallback level, uncertainty, model version.
Never infers 100% from 3/3. Excludes hidden simulator features.

## 4. Pricing (M4)

Versioned agreements: blended %, fixed success fee, cross-border surcharge, FX fee, failed-attempt
fee, authentication fee, refund fee, discounts. V1: flat blended + optional cross-border and
failed-attempt fees. Estimates store components, currency, pricing version; actual fees are
reconciled later and never overwrite estimates.

Fixture: $100 → A 2.9%+$0.30 = $3.20; B 2.5%+$0.30 = $2.80; C 2.2%+$0.30 = $2.50. If A later
reports $3.45: variance $0.25; expected proceeds $96.80, actual $96.55.

## 5. Strategies (M5 ✅ — `lib/routing/strategies.ts`, ADR-026)

Implemented: each strategy has one primary objective over eligible candidates, then the
tie-break chain below; the deciding rule is stored as `tie_break_rule`. Round robin = seeded
hash of the payment id (propensity 1/k); lowest latency uses `median_latency.v1`
(region+PSP median → PSP median → 400 ms default; trained by `npm run train`). `npm run score`
prints the chosen strategy's ranking and every other strategy's choice.

Static primary (± basic eligible failover), round robin, least estimated cost, highest
predicted approval, lowest predicted latency (demo), **expected contribution** (flagship).
Experiment arms: static, round robin, least cost, highest approval, expected contribution;
plus static-with-basic-failover control and no-failover static reliability benchmark. Identical
retry rules across arms when isolating routing effects.

Expected contribution for eligible route i:

```
E[contribution_i] = p_i · (V·m − F_i) − (1 − p_i) · D_i
```

V amount, m margin, F_i success fee, D_i expected failure fee. V1 assumes authorized ⇒ captured
(stated limitation). V2 adds conditional capture, fraud/chargeback, refunds, latency-related
conversion, contracts. No arbitrary weighted sums of dollars, ms and probabilities.

Fixture (V=$100, m=30%, D=0): A p=.93 fee $3.20 → $24.924; B .97, $2.80 → $26.384;
C .91, $2.50 → $25.025 → **B wins** despite C's lower fee. Rounding HALF_UP to minor units at
the final step only.

Tie-break (deterministic): higher contribution → higher probability → lower fee → merchant
preference order → provider id lexical.

Decision trace fixture: selected psp_b, policy profit_v3, model historical_v1, p=0.97,
fee 280, contribution 2638, n=10,000; A 2492, C 2503.

## 6. Policies (M5/M7)

Implemented in M5 (ADR-027): `routing_policies` (immutable versions, one active, audited
activation, rollback by copy) managed with `npm run policy -- list|create|activate|rollback`.
Fields: strategy, margin_bps, allowed_processors, processor_rules (deny issuer countries, deny
networks, max USD-equivalent amount), retry_budget 0|1. Weighted preferences are not
implemented (no weighted sums). Preview by simulation and the admin UI arrive in M7–M8.

Draft/active/archived versions; objective, margin, allowed PSPs, country/network/amount rules,
merchant rules, retry budget. Weighted preferences require normalization and units; zero
weights validated. Mandatory protections cannot be disabled. Preview by simulation; admin
activation; audit; rollback = activate a new version copying an old one.

## 7. Retry policy (M5)

Implemented as a pure table in `lib/payments/retry.ts` (ADR-028), applied after every
definitive result and after verification turns an unknown into a confirmed failure.

| Normalized reason                                  | Action                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| approved                                           | stop                                                             |
| processor_unavailable, confirmed_technical_failure | consider eligible alternative                                    |
| insufficient_funds                                 | customer action (no V1 auto-retry)                               |
| suspected_fraud, issuer_retry_prohibited           | stop                                                             |
| invalid_credentials, expired_card                  | updated credential needed                                        |
| authentication_required                            | customer authentication                                          |
| route_not_supported                                | should not happen post-eligibility; alert + consider alternative |
| unknown_outcome                                    | **verify the original operation; never fail over**               |
| unclassified_decline                               | stop by default                                                  |

V1: at most one extra authorization attempt, only with a definitive failure, a permitted
reason, an eligible healthy alternative, compatible credential, valid authentication, retry
budget and no mandatory restriction. Unknown capture/refund outcomes are reconciled on the same
provider. Real-world retry rules (network advice codes, agreements) must be verified before
any real integration.

M1 already provides the building blocks: normalized reasons + failure classes in the adapter
contract, the `unknown → verify` recorder path, and tests proving `not_found` is never
treated as failure.

## 7a. Health gating (M6, ADR-031)

Order of operations per routing evaluation: eligibility and mandatory rules → **health check
per processor** (breaker states for `account|region` and `account|*`, ramp admission by payment
id hash) → scoring of remaining candidates → strategy. A blocked processor is listed among the
exclusions as `health_blocked` with the breaker evidence, so the decision record explains why a
cheaper or likelier route was not used. Retry alternatives pass the same check. Probes are
reserved synchronously when the route is chosen, so concurrent payments cannot all probe a
half-open processor. Breakers gate new authorizations only.

## 8. Adaptive routing (V2/V3)

Controlled epsilon-greedy exploration (e.g. preferred 90%, alternatives 5% each, configurable
0–30%), logging actual action probabilities, never sending one payment to multiple providers.
Drift scenario (B degrades / A improves for UK Mastercard at a hidden time); compare frozen
model vs rolling estimator vs exploration; include no-change and reverse-drift cases.
V3 contextual bandit with documented off-policy evaluation limits.
