-- RailIQ M3: core merchant, credential, payment, attempt, operation and audit tables.
-- Synthetic, non-production data only. No column can hold a card number, CVV or expiry.
-- Money: bigint minor units + ISO currency. Every row is scoped by merchant + environment.

create table merchants (
  merchant_id        text primary key check (merchant_id ~ '^merchant_[a-z0-9_]+$'),
  name               text not null,
  reporting_currency text not null default 'USD' check (reporting_currency ~ '^[A-Z]{3}$'),
  margin_bps         integer not null check (margin_bps between 0 and 10000),
  config_version     text not null,
  created_at         timestamptz not null default now()
);

create table api_keys (
  key_id      text primary key check (key_id ~ '^key_'),
  merchant_id text not null references merchants,
  environment text not null check (environment in ('simulation', 'sandbox')),
  hashed_key  text not null unique check (hashed_key ~ '^[0-9a-f]{64}$'),
  prefix      text not null check (prefix like 'rk_test_%'),
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);

create table customers (
  customer_id  text primary key check (customer_id ~ '^cus_'),
  merchant_id  text not null references merchants,
  environment  text not null check (environment in ('simulation', 'sandbox')),
  home_country text not null check (home_country ~ '^[A-Z]{2}$')
);

create table credentials (
  credential_id           text primary key check (credential_id ~ '^cred_'),
  merchant_id             text not null references merchants,
  environment             text not null check (environment in ('simulation', 'sandbox')),
  customer_id             text not null references customers,
  issuer_country          text not null check (issuer_country ~ '^[A-Z]{2}$'),
  card_network            text not null check (card_network in ('visa', 'mastercard', 'amex')),
  funding_type            text not null check (funding_type in ('credit', 'debit', 'prepaid')),
  token_type              text not null check (token_type in ('network_token', 'vault_token', 'psp_token')),
  token_provider          text check (token_provider in ('psp_a', 'psp_b', 'psp_c')),
  status                  text not null check (status in ('active', 'expired')),
  compatible_providers    text[] not null check (cardinality(compatible_providers) > 0),
  supports_authentication boolean not null,
  check ((token_type = 'psp_token') = (token_provider is not null))
);
create index credentials_scope_idx on credentials (merchant_id, environment);

create table payments (
  payment_id            text primary key check (payment_id ~ '^pay_'),
  merchant_id           text not null references merchants,
  environment           text not null check (environment in ('simulation', 'sandbox')),
  order_id              text not null,
  credential_id         text not null references credentials,
  amount_minor          bigint not null check (amount_minor > 0 and amount_minor <= 1000000000000),
  currency              text not null check (currency ~ '^[A-Z]{3}$'),
  capture_method        text not null check (capture_method in ('manual')),
  status                text not null check (status in (
                          'routing', 'authorizing', 'requires_action', 'authorized', 'unknown',
                          'failed', 'capture_pending', 'captured', 'cancel_pending', 'cancelled',
                          'partially_refunded', 'refunded')),
  processor_id          text check (processor_id in ('psp_a', 'psp_b', 'psp_c')),
  active_attempt_id     text,
  failure_reason        text,
  amount_captured_minor bigint not null default 0
                          check (amount_captured_minor >= 0 and amount_captured_minor <= amount_minor),
  policy_version        text not null,
  created_at            timestamptz not null,
  updated_at            timestamptz not null,
  unique (merchant_id, environment, order_id),
  -- Captured revenue only exists in captured/refund states.
  check (amount_captured_minor = 0 or status in ('captured', 'partially_refunded', 'refunded'))
);
create index payments_scope_created_idx on payments (merchant_id, environment, created_at desc);

create table payment_attempts (
  attempt_id             text primary key check (attempt_id ~ '^att_'),
  payment_id             text not null references payments,
  attempt_index          integer not null check (attempt_index >= 1),
  processor_id           text not null check (processor_id in ('psp_a', 'psp_b', 'psp_c')),
  provider_operation_key text not null,
  provider_reference     text,
  status                 text not null check (status in (
                           'intent_recorded', 'authorized', 'requires_action',
                           'confirmed_failure', 'rejected_not_executed', 'unknown')),
  raw_code               text,
  normalized_reason      text,
  failure_class          text check (failure_class in ('issuer_decline', 'technical', 'capability')),
  latency_ms             integer check (latency_ms >= 0),
  created_at             timestamptz not null,
  updated_at             timestamptz not null,
  unique (processor_id, provider_operation_key),
  unique (payment_id, attempt_index)
);
-- Financial invariant: at most one successful authorization per payment.
create unique index payment_attempts_one_authorized_idx
  on payment_attempts (payment_id) where status = 'authorized';

alter table payments
  add constraint payments_active_attempt_fk
  foreign key (active_attempt_id) references payment_attempts deferrable initially deferred;

create table payment_events (
  event_id        text primary key check (event_id ~ '^pev_'),
  payment_id      text not null references payments,
  type            text not null,
  previous_status text,
  new_status      text not null,
  source          text not null check (source in ('api', 'provider_result', 'status_verification')),
  correlation_id  text,
  detail          jsonb not null default '{}',
  occurred_at     timestamptz not null,
  seq             bigint generated always as identity
);
create index payment_events_payment_idx on payment_events (payment_id, seq);

create table captures (
  capture_id             text primary key check (capture_id ~ '^cap_'),
  payment_id             text not null references payments,
  attempt_id             text not null references payment_attempts,
  provider_operation_key text not null unique,
  amount_minor           bigint not null check (amount_minor > 0),
  currency               text not null check (currency ~ '^[A-Z]{3}$'),
  status                 text not null check (status in ('intent_recorded', 'succeeded', 'failed', 'unknown')),
  raw_code               text,
  created_at             timestamptz not null,
  updated_at             timestamptz not null
);

create table operations (
  operation_id    text primary key check (operation_id ~ '^op_'),
  merchant_id     text not null references merchants,
  environment     text not null check (environment in ('simulation', 'sandbox')),
  operation_type  text not null check (operation_type in ('payment.create', 'payment.capture', 'payment.cancel')),
  idempotency_key text not null check (length(idempotency_key) between 1 and 255),
  request_hash    text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  status          text not null check (status in ('in_progress', 'completed')),
  payment_id      text references payments,
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz not null,
  completed_at    timestamptz,
  unique (merchant_id, environment, operation_type, idempotency_key),
  check ((status = 'completed') = (response_status is not null))
);

create table audit_logs (
  audit_id    bigint generated always as identity primary key,
  actor       text not null,
  action      text not null,
  entity      text not null,
  previous    jsonb,
  new         jsonb,
  at          timestamptz not null default now()
);

-- Append-only tables: block UPDATE and DELETE.
create function railiq_forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name;
end;
$$;
create trigger payment_events_append_only before update or delete on payment_events
  for each row execute function railiq_forbid_mutation();
create trigger audit_logs_append_only before update or delete on audit_logs
  for each row execute function railiq_forbid_mutation();

-- Σ captures (succeeded or pending) ≤ authorized amount.
create function railiq_check_capture_total() returns trigger language plpgsql as $$
declare
  total bigint;
  authorized bigint;
begin
  select coalesce(sum(amount_minor), 0) into total from captures
    where payment_id = new.payment_id and status <> 'failed';
  select amount_minor into authorized from payments where payment_id = new.payment_id;
  if total > authorized then
    raise exception 'capture total % exceeds authorized amount % for %', total, authorized, new.payment_id;
  end if;
  return new;
end;
$$;
create constraint trigger captures_total_check after insert or update on captures
  deferrable initially immediate
  for each row execute function railiq_check_capture_total();

-- Row-level security: enabled everywhere with no policies, so Supabase's public roles
-- (anon/authenticated) can read nothing. The RailIQ server connects as the database owner.
-- Dashboard user policies arrive with Supabase Auth in M7.
alter table merchants enable row level security;
alter table api_keys enable row level security;
alter table customers enable row level security;
alter table credentials enable row level security;
alter table payments enable row level security;
alter table payment_attempts enable row level security;
alter table payment_events enable row level security;
alter table captures enable row level security;
alter table operations enable row level security;
alter table audit_logs enable row level security;
revoke all on all tables in schema public from anon, authenticated;
