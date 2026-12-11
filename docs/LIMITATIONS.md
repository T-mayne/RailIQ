# RailIQ V1: Known limitations

RailIQ V1 is a **simulation-first, non-production research prototype**. This page lists what
it does not do, or does only partly, so that nobody reads more into the demo than it supports.
Each item links to its source (milestone report or ADR). The production gaps (contracts, PCI DSS,
acquiring, SCA rules, operations, legal) are in [SECURITY.md §7](SECURITY.md#production-gaps).
**None of them is fulfilled.**

## 1. What the numbers mean

- **Everything is synthetic.** The processors (PSP A/B/C), issuers, customers, approval rates,
  fees and latency are invented magnitudes in a seeded simulated world. A ranking of
  strategies here says nothing about real processors (all reference experiments carry this
  caveat).
- **Fees and contribution are modeled.** Fees are pre-call estimates from versioned synthetic
  pricing. Actual fees and fee variance need reconciliation (M12). Contribution = captured ×
  30% margin − all estimated attempt fees, with no losses or chargebacks.
- **The north star comes from an experiment, not from traffic.** The overview's "incremental
  contribution per 1,000 requests" is the paired difference from the stored reference
  experiment A for the active strategy, labelled with its id. It is never computed from
  observational traffic.
- **Three seeds give wide intervals.** "Not distinguishable from 0" means _not shown_, not
  _absent_ (M8a report §4).
- **The headline metrics don't price double charges.** Experiment E's naive resubmission "wins"
  on authorization and contribution while charging 39 customers twice per 20k requests. The lab
  screen shows a warning whenever any arm has duplicates (M8a, M8b).
- **The estimator has home advantage.** The approval model was trained on October data from the
  same synthetic world, so approval-seeking strategies have information a real deployment
  would have to earn (experiment caveats; M9 replaces the estimator).

## 2. Findings against RailIQ that stay as they are

These are pre-registered results. They are kept, not re-tuned (ADR-042, ADR-044).

- **A:** least-cost routing beats expected-contribution on contribution in this world
  (+$82 per 1,000 requests, CI +$14 to +$151).
- **B3:** the circuit breaker never opens for a UK-only degradation at prototype volume. Its
  60 s window never reaches 30 requests per region. **Low-volume faults are invisible to the
  breaker** (also M6 report §4).
- **D:** a frozen model keeps routing UK Mastercard to the processor that degraded (−7.4 pp
  first-attempt authorization in that segment). Adaptive learning is M10.

## 3. Architecture and operations

- **Single instance.** Breaker state, simulated providers, simulation conditions, the webhook
  worker and lab experiment jobs all live in one server process (ADR-031, ADR-043). A restart
  resets breakers and conditions, and marks running experiments `failed`; they are never
  resumed.
- **Recovery is on demand plus the worker.** Unknown outcomes are re-checked by the background
  worker or `npm run recover`. A capture that crashed before reaching the provider ends
  `exhausted` for manual review (M5).
- **Refunds, settlement and payouts are not implemented.** Refund webhooks are recorded as
  `ignored_unsupported` (M6). Settlement and reconciliation are M12.
- **Prototype-scale analytics.** Facts for a window are loaded into memory with a cap. There
  are no materialized summaries (M7a).
- **Lab experiments are small.** At most 5,000 requests × 3 seeds × 4 arms. Full-size runs
  (100k, ≈ 2 GB RAM per arm) are CLI-only. During the largest lab run, API reads slowed from
  ≈ 15 ms to ≈ 100 ms (ADR-043).
- **Round robin balances statistically** (hash-based), not exactly (M5).

## 4. Security and access

- **Demo authentication only.** No passwords: anyone who can reach the local server can pick
  a synthetic user on the login page. Roles and scopes are enforced server-side on every
  action, but identity itself is not verified (M7a). Not suitable for any network exposure.
- **Synthetic secrets.** Webhook signing secrets are derived from one local base secret. The
  admin token for internal endpoints is local only (M5, M6).
- **Secret scanning uses our own script** (`npm run security:scan`), not a dedicated scanner
  such as gitleaks. It has fewer rules, and there is no new dependency (ADR-044).
- **Accessibility:** automated checks only (names, keyboard path, skip link). No full WCAG
  audit (M7b).

## 5. Testing and delivery

- **CI covers only part of the suite.** The GitHub Actions workflow runs format, lint, typecheck,
  the Vitest suite against Postgres, and the build. Playwright needs the seeded local dev
  database and runs locally only. The results quoted in the docs come from local runs.
- **No deployment.** V1 runs on `localhost` only. Hosted deployment is planned (M14).
- **No real provider integration.** The Stripe sandbox adapter (test mode only) is planned (M11).
