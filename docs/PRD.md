# RailIQ — Product Requirements Document

Status: living document · Owner: product owner (Rail Analysis Labs) · Source of truth:
[spec/MASTER_SPEC.md](spec/MASTER_SPEC.md) §01–03, §17, §20–21, §26–27.

> All performance, pricing and market numbers in this PRD are **hypothetical** until measured
> by a reproducible run or validated with customers.

## 1. Thesis and vision

_Every transaction. The optimal route._ RailIQ is an intelligence layer between merchant
checkout and the merchant's eligible PSP/acquiring paths. It maximizes **incremental merchant
contribution**, keeps payments flowing safely during provider incidents, and explains payment
performance with evidence.

RailIQ is **not** a bank, issuer, card network, processor, acquirer or custodian of funds, and
it never makes issuer authorization decisions.

## 2. Problem

Merchants with several PSPs face unnecessary declines, outages, fragmented analytics,
expensive acquiring paths and little visibility into the financial value of routing choices.

Illustration (hypothetical): $100M/month attempted over 1M payments at $100 AOV; at a 92%
authorization rate $8M is declined. Not all declines are recoverable — issuer restrictions,
insufficient funds and fraud signals are legitimate — so declined volume ≠ lost revenue.
Default demo merchant: ~100,000 requests/month (~$10M).

## 3. Customers and personas

Target: mid-market and enterprise online retailers and marketplaces, $50M–$1B annual volume,
multiple PSP accounts and markets. Start with **online, customer-initiated, one-time card
payments** only.

| Persona | Role                   | Needs                                                                    | Primary surfaces                                      |
| ------- | ---------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------- |
| Sarah   | Head of Payments / CFO | Quantify authorization, cost, risk, continuity, incremental contribution | Overview, Experiments, ROI                            |
| Daniel  | Payments PM            | Find weak segments, configure and compare policies, evaluate pilots      | Analytics, Policy builder, Experiments                |
| Alex    | Payments engineer      | Reliable unified API, deterministic lifecycle, idempotency, debugging    | Developer portal, Processor config, Traces            |
| Rachel  | Payment ops analyst    | Diagnose incidents, understand failures, reconcile                       | Transaction explorer, Health, Reconciliation, Copilot |

## 4. Jobs to be done

1. When a payment is initiated, pick an eligible route with the best expected economic outcome.
2. When a provider fails, keep payments flowing **without duplicate authorizations**.
3. When results change, explain the source of deterioration and propose a measurable improvement.
4. When leadership evaluates investment, quantify incremental contribution against a credible
   counterfactual baseline, distinguishing payment volume from revenue and profit.

## 5. Success metrics and guardrails

- **North star:** incremental merchant contribution per 1,000 payment requests vs a comparable baseline.
- **Supporting:** first-attempt and eventual authorization, captured volume, recovery rate,
  processing cost, latency, technical errors, duplicate authorization rate, unresolved payments,
  risk/chargeback indicators, policy compliance.
- **Guardrails:** never trade away mandatory restrictions, customer consent or transaction
  safety for authorization rate. Duplicate authorizations are tracked as attempted / prevented /
  actual separately.

## 6. Positioning

Payment orchestration is an established category (Stripe, Adyen, Primer, Payrails,
PayPal/Braintree and others). RailIQ claims **no novelty and no competitor gaps** without
evidence. The portfolio differentiates on: explainable economic decisions, an independent
simulator, transparent reproducible experiments, and evidence-grounded operations
intelligence. Recruiting targets: Stripe, PayPal, Visa, Mastercard, Adyen, Google Pay,
Checkout.com, JPMorgan and adjacent infrastructure companies.

## 7. Releases (full scope preserved)

**V1 — Core MVP.** Synthetic ecosystem; three independent simulated processors; synthetic
credential registry; unified payment API; payment state machine; full capture; capability
registry; historical approval estimation with sparse-data fallback; fee estimation;
static / round-robin / least-cost / highest-approval / expected-contribution routing;
conservative retries; idempotency; asynchronous events; circuit breakers; dashboard;
transaction explorer; policies; processor screens; simulator; reproducible experiment lab;
baseline security and testing from the first commit.

**V2 — Intelligence and integration.** Logistic regression (+ optional GBT comparison),
calibration, model governance, controlled exploration, drift tests, AI Copilot, Stripe
sandbox adapter, capture/void/refund lifecycle, settlement/fee reconciliation, developer
portal, richer analytics, configurable pricing. V1 stays independently launchable.

**V3 — Advanced backlog.** Contextual bandit, advanced rules and policy experiments,
multi-merchant administration, additional payment methods (bank transfer, mobile money,
stablecoins, APMs), advanced risk/capture/refund economics, contractual commitments and
interchange-plus, production-grade scaling research. Prerequisites and tests are specified
before implementation; not on the initial critical path.

## 8. Product surfaces (V1 unless noted)

1. **Executive overview** — volumes, first/eventual authorization, contribution, incremental
   contribution vs baseline, recovered volume, fees, savings, technical errors, pending,
   duplicates; time series, traffic share, regional breakdown, health; ROI calculator; modeled
   vs observed clearly labelled; drill-down preserves filters and reconciles with transactions.
2. **Transaction explorer** — paginated search/filter/export; detail page with credential
   metadata, eligible/excluded routes and score breakdown, versions, event timeline, sanitized
   provider responses, estimated/actual fees, capture/refund/settlement refs, pending next action.
3. **Processor management** — capabilities, pricing versions, support matrices, traffic share,
   observed auth/latency/errors, circuit state, incidents, recovery tests, config audit;
   simulation-only controls that change real engine behaviour.
4. **Routing policy builder** — objectives, margin, allowed processors, rules, retry budget
   (0/1 in V1), preview vs active, admin activation, audit, rollback-by-new-version.
5. **Performance analytics** — heatmaps, drill-downs, like-for-like provider comparison,
   declines, mix, fee/FX, latency distributions, sample sizes and uncertainty.
6. **Experimentation lab** — scenario/strategy/seed selection, bounded runs, progress,
   cancellation, results with variance and a reproducibility manifest; precomputed reference runs.
7. **Payment simulator & decision lab** — submit synthetic payments through the real API under
   named scenarios; interactive expected-contribution model; traffic and breaker visuals.
8. **Copilot (V2)**, 9. **Developer portal**, 10. **Settings** — see spec §21.

Every screen reads the same API and data contracts. No hardcoded business KPIs.

## 9. Definition of success

A recruiter opens a public demo, submits a synthetic payment, sees a real routing decision and
trace, triggers an incident, watches safe failover, compares reproducible strategies and asks
an evidence-grounded analyst a question. Every number comes from records or transparent model
assumptions. The app is explicitly non-production.

## 10. Commercial hypotheses (to validate, not claims)

Pricing hypotheses: $1,000–$5,000/month platform fee; $0.01–$0.03 per request; optional share
of verified savings. GTM: analytics-only assessment → shadow recommendations → controlled
merchant-approved pilot → measured rollout. Discovery: 5–10 practitioner interviews, only with
owner authorization; never fabricated. Data flywheel is a hypothesis limited by permissions,
heterogeneity and selection bias. Detail: spec §26.

## 11. Out of scope for the prototype

Live payment processing; real PAN/CVV; a real card vault; PCI DSS claims; real acquiring or
network connectivity; funds custody; production SLAs. Production gaps are listed in
[SECURITY.md](SECURITY.md#production-gaps).
