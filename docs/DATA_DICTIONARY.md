# RailIQ — Data Dictionary

Source: [spec](spec/MASTER_SPEC.md) §05, §07–08. Sections marked **M1** exist in code today
(TypeScript/Zod, in-memory). Sections marked **planned** are the PostgreSQL design for M3+;
migrations will be generated from this document and it will be updated to match.

Conventions (all tables): `id` text with synthetic prefix; `merchant_id` and `environment`
(`simulation | sandbox | test | demo`) on every merchant-scoped row; experiment rows add
`run_id`; `created_at`/`updated_at` `timestamptz` in UTC; money as `bigint` minor units +
`char(3)` currency; rates as `numeric(9,6)`; historical decision/event rows are append-only.

## 1. Implemented in M1

### PaymentRequest (`lib/payments/types.ts`) — canonical internal input

| Field                  | Type                       | Notes                                                     |
| ---------------------- | -------------------------- | --------------------------------------------------------- |
| payment_id             | `pay_\d+`                  | Sequential in arrival order                               |
| merchant_id            | `merchant_*`               | `merchant_nova`                                           |
| customer_id            | `cus_*`                    | Persistent synthetic customer                             |
| credential_id          | `cred_*`                   | Synthetic credential (no PAN)                             |
| amount_minor           | int > 0                    | Presentment currency minor units                          |
| currency               | ISO 4217                   | USD GBP EUR BRL INR GHS (JPY, KWD supported by money lib) |
| merchant_country       | ISO 3166 α-2               | US                                                        |
| issuer_country         | ISO 3166 α-2               | From credential                                           |
| card_network           | visa \| mastercard \| amex | From credential                                           |
| funding_type           | credit \| debit \| prepaid | From credential                                           |
| transaction_type       | customer_initiated         | V1 scope                                                  |
| channel                | ecommerce                  | V1 scope                                                  |
| created_at             | ISO-8601 UTC               | Virtual clock                                             |
| amount_reporting_minor | int                        | USD value at `fx_snapshot_id` (reporting only)            |
| reporting_currency     | USD                        |                                                           |
| fx_snapshot_id         | text                       | e.g. `fx_synthetic_2026_11_v1`                            |

### SyntheticCustomer

`customer_id`, `merchant_id`, `home_country`, `created_at`. No names, emails, addresses or
protected traits.

### SyntheticCredential — pre-route metadata only

| Field                                      | Notes                                     |
| ------------------------------------------ | ----------------------------------------- |
| credential_id, customer_id                 |                                           |
| issuer_id, issuer_name                     | `iss_gb_a`, "Synthetic GB Issuer A"       |
| issuer_country, card_network, funding_type | Synthetic BIN-style metadata              |
| token_type                                 | network_token \| vault_token \| psp_token |
| token_provider                             | Issuing provider for psp_token, else null |
| status                                     | active \| expired (observable)            |
| compatible_providers                       | Providers that can use this credential    |
| supports_authentication                    | Synthetic SCA capability                  |

Hidden latent conditions (blocked card, per-payment issuer condition) are **not** fields of
the credential; they are derived inside `simulator/hidden/world.ts` only.

### AttemptRecord (RailIQ side, `lib/payments/attempt-recorder.ts`)

`attempt_id`, `payment_id`, `provider_id`, `provider_operation_key` (unique per provider),
`amount_minor`, `currency`, `status` (`intent_recorded | authorized | requires_action |
confirmed_failure | rejected_not_executed | unknown`), `provider_reference`, `raw_code`,
`normalized_reason`, `failure_class` (`issuer_decline | technical | capability`), `latency_ms`,
`created_at`, `updated_at`, `events[]` (`at`, `type`, `previous_status`, `new_status`, `detail`).

### ProviderPaymentRecord (simulator side — independent store)

`provider_reference`, `provider_operation_key`, `merchant_reference`, `credential_id`,
`amount_minor`, `currency`, `status` (`requires_action | authorized | declined | failed |
captured | voided | refunded | partially_refunded`), `raw_code`, `amount_authorized_minor`,
`amount_captured_minor`, `amount_refunded_minor`, `authentication_id`, `authentication_state`,
`created_at`, `updated_at`, `visible_at`.

### ProviderEvent (simulator outbox → webhook delivery)

`event_id`, `provider_id`, `type` (`authorization.succeeded | authorization.failed |
payment.requires_action | capture.succeeded | refund.succeeded | authorization.voided`),
`provider_reference`, `provider_operation_key`, `merchant_reference`, `status` (provider status
right after the change), `raw_code`, `amount_authorized_minor`, `amount_captured_minor`,
`amount_refunded_minor`, `currency`, `sequence` (monotonic per provider_reference), `created_at`.
Delivered as `DeliveryEnvelope` {`delivery_id`, `event_id`, `attempt` (1 = first, 2+ =
duplicate), `deliver_at`, headers incl. `x-railiq-sim-signature`, `raw_body`}.

### Dataset export (`npm run generate`)

`payments.csv` (PaymentRequest columns), `credentials.csv`, `customers.csv`, `metadata.json`
(generator version, seed, config versions + hash, FX snapshot, CSV SHA-256, measured stats).

## 2. PostgreSQL schema

**Implemented in M3** (`supabase/migrations/20261209000001_core_payments.sql`): `merchants`,
`api_keys`, `customers`, `credentials`, `payments` (adds `cancel_pending`, `failure_reason`,
`amount_captured_minor`, `policy_version`), `payment_attempts`, `payment_events` (append-only via
trigger), `captures` (Σ ≤ authorized via constraint trigger), `operations`, `audit_logs`
(append-only). Row-level security is enabled on every table with no public policies. Enforced in
the database: one authorized attempt per payment (partial unique index), unique provider operation
key, unique (merchant, environment, order_id), unique idempotency key per operation type, amount
bounds, and captured amount only in captured/refund states.

**Implemented in M4** (`supabase/migrations/20261209000002_routing_evidence.sql`):

- `credentials.issuer_id` (pre-route issuer identity).
- `payment_attempts`: `account_id`, `estimated_fee_minor`, `fee_currency`, `fee_breakdown` jsonb,
  `pricing_version` (all immutable via trigger) and `actual_fee_minor` (null until M12).
- `processors` (global capabilities) and `processor_accounts` (merchant enablement), keyed by
  `registry_version`; CHECK min ≤ max.
- `pricing_agreements` keyed by (`book_version`, `agreement_id`): bps/fixed components,
  `[effective_from, effective_to)`; `btree_gist` exclusion constraint forbids overlapping periods
  per account; immutable.
- `routing_observations`: RailIQ's logged first attempts (features, chosen processor, eligible set,
  allocation probability, label, resolution source, finality, raw/normalized code, latency, fee
  estimate, versions); append-only. `model_versions`: parameters, training window, excluded labels,
  data hash and counts; immutable.
- `routing_decisions`: every candidate's predicted approval, evidence, interval, fee breakdown and
  expected contribution, exclusions with reason codes, all versions, tie-break rule, selection
  propensity; append-only; CHECK selected processor ⇔ attempt present.

**Implemented in M5** (`supabase/migrations/20261209000003_policies_recovery.sql`):

- `routing_policies`: policy_id `pol_<merchant>_<env>_v<n>`, version, status
  (draft/active/archived), strategy, margin_bps, allowed_processors, processor_rules jsonb,
  retry_budget 0|1, notes, based_on, created/activated/archived by/at. Content immutable,
  lifecycle forward-only, never deleted (trigger); partial unique index = one active per
  merchant+environment. Activation writes `audit_logs`.
- `payment_attempts`: `attempt_context` (first_attempt | retry), `authentication_id`; CHECK
  `attempt_index ≤ 2` (one V1 retry).
- `routing_decisions`: `attempt_context`, `retry` jsonb (failed attempt, processor, reason, why).
- `payment_events.source` adds `recovery`; `operations` adds `lease_owner`, `lease_expires_at`
  and operation type `payment.authenticate`.
- `unresolved_operations`: payment, kind (verify_authorization | verify_capture | verify_cancel),
  status (open | resolved | exhausted), checks ≤ max_checks, next_check_at, resolution; one open
  item per payment+kind.
- `idempotency_guard_events` (append-only): idempotent_replay, idempotency_in_progress,
  idempotency_conflict, duplicate_order, failover_blocked_unknown, stale_transition_rejected.

All new tables have RLS enabled with no public policies. The rest of the table below is the plan
for later milestones.

| Table                                              | Key fields                                                                                                                                                                                                                                                                                                                                                                                          | Constraints / indexes                                                                                                                             |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| merchants                                          | id, name, reporting_currency, margin_bps, settings jsonb                                                                                                                                                                                                                                                                                                                                            |                                                                                                                                                   |
| merchant_users                                     | merchant_id, user_id, role (viewer/analyst/admin)                                                                                                                                                                                                                                                                                                                                                   | PK (merchant_id, user_id)                                                                                                                         |
| customers                                          | id, merchant_id, environment, home_country                                                                                                                                                                                                                                                                                                                                                          | FK merchant                                                                                                                                       |
| credentials                                        | id, customer_id, issuer_*, network, funding, token_type, token_provider, status, compatible_providers text[], supports_authentication                                                                                                                                                                                                                                                               | FK customer; no PAN columns exist                                                                                                                 |
| processors                                         | id, adapter_type (simulated/stripe_sandbox), environment                                                                                                                                                                                                                                                                                                                                            |                                                                                                                                                   |
| processor_accounts                                 | id, merchant_id, processor_id, enabled currencies/networks, account status, regions, min/max amount, auth/capture capabilities, credential capabilities                                                                                                                                                                                                                                             | FK; CHECK min ≤ max                                                                                                                               |
| pricing_rules                                      | id, processor_account_id, version, components jsonb (pct_bps, fixed_minor, cross_border_bps, fx_bps, failed_fee_minor, auth_fee_minor, refund_fee_minor), currency, effective_from/to                                                                                                                                                                                                               | immutable once active; exclusion constraint on overlapping periods                                                                                |
| payments                                           | id, merchant_id, environment, order_id, credential_id, amount_minor, currency, status, active_attempt_id, capture_method, policy_version, idempotency_ref, created_at                                                                                                                                                                                                                               | partial UNIQUE (merchant_id, environment, order_id) except failed-without-attempt (M6 `payments_order_executed_idx`); CHECK amount_minor > 0      |
| payment_attempts                                   | id, payment_id, processor_account_id, attempt_index, provider_operation_key, provider_reference, outcome, raw_code, normalized_reason, failure_class, latency_ms, estimated_fee_minor, actual_fee_minor, status, timestamps                                                                                                                                                                         | UNIQUE (processor_account_id, provider_operation_key); UNIQUE (payment_id, attempt_index); partial UNIQUE (payment_id) WHERE outcome='authorized' |
| routing_decisions                                  | id, payment_id, attempt_id, candidates jsonb (eligible + excluded with reason codes, scores, probabilities, evidence counts, fallback level), policy_version, model_version, pricing_version, strategy, tie_break_rule, selection_propensity                                                                                                                                                        | append-only                                                                                                                                       |
| routing_policies                                   | id, merchant_id, version, objective, constraints jsonb, margin_bps, retry_budget, lifecycle (draft/active/archived), activated_by/at                                                                                                                                                                                                                                                                | one active per merchant+environment                                                                                                               |
| payment_events                                     | id, payment_id, type, previous_state, new_state, source, correlation_id, occurred_at                                                                                                                                                                                                                                                                                                                | append-only                                                                                                                                       |
| provider_events (M6)                               | PK (provider_id, event_id), event_type, provider_reference, provider_operation_key, sequence, payload jsonb (allow-listed/redacted), signature_timestamp, received_at, delivery_count, merchant_id, environment, processing_status (received/applied/ignored_*/conflict/failed/dead_lettered), processing_attempts, next_attempt_at, last_error, payment_id, attempt_id, detail jsonb, processed_at | content immutable + no delete (trigger); due + reference indexes                                                                                  |
| webhook_rejections (M6)                            | provider_id, reason (bad_signature/timestamp_out_of_tolerance/malformed_payload/provider_mismatch/payload_too_large/unknown_provider), received_at                                                                                                                                                                                                                                                  | append-only; no payload stored                                                                                                                    |
| operations                                         | id, merchant_id, environment, operation_type, idempotency_key, request_hash, lease_owner, lease_expires_at, execution_status, reconciliation_status, result_ref                                                                                                                                                                                                                                     | UNIQUE (merchant_id, environment, operation_type, idempotency_key)                                                                                |
| health_windows (M6)                                | PK (scope, minute), processor_id, account_id, region, requests, technical, timeouts, issuer_declines, p50_ms/p95_ms/p99_ms                                                                                                                                                                                                                                                                          | append-only; CHECK counts ≤ requests                                                                                                              |
| circuit_breaker_events (M6)                        | event_id `brk_…`, processor_id, account_id, region, scope, config_version, from_state, to_state, reason, window_counts jsonb, cooldown_ms, occurred_at, run_id (M7b, FK runs: the run whose clock produced it)                                                                                                                                                                                      | append-only; CHECK from ≠ to                                                                                                                      |
| captures / refunds                                 | id, payment_id, original_attempt_id, provider_operation_key, amount_minor, currency, status, timestamps                                                                                                                                                                                                                                                                                             | trigger/CHECK: Σcaptures ≤ authorized; Σrefunds ≤ captured                                                                                        |
| settlements                                        | id, processor_account_id, batch_ref, gross/fee/net minor, currency, fx_rate, report_ref, matching_state                                                                                                                                                                                                                                                                                             |                                                                                                                                                   |
| reconciliation_exceptions                          | id, type, evidence jsonb, resolution_status, reviewer, resolved_at                                                                                                                                                                                                                                                                                                                                  |                                                                                                                                                   |
| experiments / experiment_runs / experiment_results | strategies, seeds, dataset hash, config/software/model versions, scenario, status, metrics jsonb, export metadata, run_id                                                                                                                                                                                                                                                                           | runs isolated by run_id                                                                                                                           |
| model_versions                                     | id, model, features, training window, evaluation jsonb, artifact_hash, activation state                                                                                                                                                                                                                                                                                                             |                                                                                                                                                   |
| audit_logs                                         | actor, action, entity, previous jsonb, new jsonb, at, merchant_id (M7b, FK), environment (M7b, check)                                                                                                                                                                                                                                                                                               | append-only                                                                                                                                       |
| runs (M7)                                          | run_id `run_…`, merchant_id, environment, kind (live/populate/experiment), label, scenario, seed, manifest jsonb, created_at, completed_at                                                                                                                                                                                                                                                          | identity immutable; manifest settable once on completion; no delete                                                                               |
| app_users (M7)                                     | user_id `usr_…`, merchant_id, environment, display_name, role (viewer/analyst/admin), created_at, disabled_at                                                                                                                                                                                                                                                                                       | synthetic demo users only; no passwords                                                                                                           |
| experiments (M8)                                   | experiment_id `exp_<key>_<hash12>`, merchant_id, environment, experiment_key, kind (reference/lab), title, definition jsonb, definition_sha256, status (running/completed/failed/cancelled), manifest jsonb, comparisons jsonb, error, created_by, created_at, completed_at                                                                                                                         | leaves `running` once (completed_at set together, CHECK); then immutable; never deleted                                                           |
| experiment_arms (M8)                               | (experiment_id, arm_id, seed) PK, label, population_sha256, metrics jsonb (central metrics + evaluator-only duplicate counts), http jsonb, wall_ms                                                                                                                                                                                                                                                  | append-only                                                                                                                                       |
| operations.run_id (M7)                             | nullable FK → runs, set when the operation is claimed                                                                                                                                                                                                                                                                                                                                               | recovery only takes over leases of its own run (each run has its own clock)                                                                       |
| payments.run_id (M7)                               | nullable FK → runs                                                                                                                                                                                                                                                                                                                                                                                  | index (merchant_id, environment, run_id, created_at)                                                                                              |
| api_keys                                           | id, merchant_id, environment, hashed_key, prefix, revoked_at                                                                                                                                                                                                                                                                                                                                        | key stored hashed only                                                                                                                            |

Relationships: merchant → payments, processor accounts, policies, experiments; processor →
accounts → pricing rules, attempts; payment → attempts → routing decisions; payment → events,
captures → refunds. Simulated provider-side operations are stored separately from canonical rows.

## 3. Financial invariants

- One payment may have many attempts but at most one intended successful authorization
  (fail on A then succeed on B = 1 payment, 2 attempts, $100 authorized, not $200).
- Σ captures ≤ authorized; Σ refunds ≤ captured; unknown/failed payments are never captured revenue.
- Currencies are never summed without conversion; report original-currency totals and
  reporting-currency totals separately.
- Operation/attempt intent is persisted before external calls.
- Estimated fees are never overwritten by actual fees; variance is a separate value.
