-- M4: capability registry, versioned pricing, routing observations, model versions and
-- append-only routing decisions. All values synthetic / hypothetical.
-- Requires a fresh database (npm run db:reset): new NOT NULL columns have no backfill.

create extension if not exists btree_gist;

-- Pre-route issuer identity (as a BIN lookup would provide).
alter table credentials add column issuer_id text not null check (issuer_id ~ '^iss_');

-- Fee estimate recorded with the attempt intent, before the provider call. Never overwritten;
-- actual fees arrive with reconciliation (M12).
alter table payment_attempts
  add column account_id          text   not null,
  add column estimated_fee_minor bigint not null check (estimated_fee_minor >= 0),
  add column fee_currency        text   not null check (fee_currency ~ '^[A-Z]{3}$'),
  add column fee_breakdown       jsonb  not null,
  add column pricing_version     text   not null,
  add column actual_fee_minor    bigint check (actual_fee_minor >= 0);

create function railiq_forbid_estimate_change() returns trigger language plpgsql as $$
begin
  if new.estimated_fee_minor <> old.estimated_fee_minor or new.fee_currency <> old.fee_currency
     or new.fee_breakdown <> old.fee_breakdown or new.pricing_version <> old.pricing_version
     or new.account_id <> old.account_id then
    raise exception 'fee estimate of attempt % is immutable', old.attempt_id;
  end if;
  return new;
end;
$$;
create trigger payment_attempts_estimate_immutable before update on payment_attempts
  for each row execute function railiq_forbid_estimate_change();

-- Global provider capabilities vs merchant account enablement (two layers, ELIG-01/02).
create table processors (
  registry_version        text not null,
  processor_id            text not null check (processor_id in ('psp_a', 'psp_b', 'psp_c')),
  currencies              text[] not null,
  networks                text[] not null,
  token_types             text[] not null,
  supports_authentication boolean not null,
  capture_methods         text[] not null,
  channels                text[] not null,
  primary key (registry_version, processor_id)
);

create table processor_accounts (
  registry_version       text not null,
  account_id             text not null,
  processor_id           text not null,
  merchant_id            text not null references merchants,
  status                 text not null check (status in ('active', 'paused')),
  currencies             text[] not null,
  networks               text[] not null,
  token_types            text[] not null,
  acquiring_country      text not null check (acquiring_country ~ '^[A-Z]{2}$'),
  issuer_countries       text[],
  min_amount_usd_minor   bigint not null check (min_amount_usd_minor >= 0),
  max_amount_usd_minor   bigint not null,
  channels               text[] not null,
  capture_methods        text[] not null,
  authentication_enabled boolean not null,
  primary key (registry_version, account_id),
  foreign key (registry_version, processor_id) references processors,
  check (min_amount_usd_minor <= max_amount_usd_minor),
  check (currencies <@ array['USD','GBP','EUR','BRL','INR','GHS','JPY','KWD']::text[])
);

-- Immutable pricing agreements; no two agreements for one account in one book overlap in time.
create table pricing_agreements (
  book_version                   text not null,
  agreement_id                   text not null,
  version                        integer not null check (version >= 1),
  processor_id                   text not null check (processor_id in ('psp_a', 'psp_b', 'psp_c')),
  account_id                     text not null,
  success_pct_bps                integer not null check (success_pct_bps between 0 and 10000),
  success_fixed_usd_minor        bigint not null check (success_fixed_usd_minor >= 0),
  cross_border_pct_bps           integer not null check (cross_border_pct_bps between 0 and 10000),
  fx_pct_bps                     integer not null check (fx_pct_bps between 0 and 10000),
  failed_attempt_fixed_usd_minor bigint not null check (failed_attempt_fixed_usd_minor >= 0),
  effective_from                 timestamptz not null,
  effective_to                   timestamptz,
  primary key (book_version, agreement_id),
  check (effective_to is null or effective_to > effective_from),
  exclude using gist (
    book_version with =,
    account_id with =,
    tstzrange(effective_from, coalesce(effective_to, 'infinity'::timestamptz), '[)') with &&
  )
);

-- RailIQ's own logged attempt outcomes (training data). Append-only.
create table routing_observations (
  observation_id         text primary key check (observation_id ~ '^obs_'),
  dataset                text not null,
  payment_id             text not null,
  attempt_id             text not null,
  created_at             timestamptz not null,
  processor_id           text not null check (processor_id in ('psp_a', 'psp_b', 'psp_c')),
  account_id             text not null,
  issuer_id              text not null,
  issuer_country         text not null,
  region                 text not null,
  card_network           text not null,
  funding_type           text not null,
  token_type             text not null,
  currency               text not null,
  amount_minor           bigint not null check (amount_minor > 0),
  amount_usd_minor       bigint not null check (amount_usd_minor >= 0),
  allocation_strategy    text not null,
  eligible_processors    text[] not null,
  allocation_probability numeric(9, 8) not null check (allocation_probability > 0 and allocation_probability <= 1),
  label                  text not null check (label in ('approved', 'issuer_declined', 'technical_failure',
                           'capability_failure', 'requires_action', 'unresolved')),
  resolved_by            text check (resolved_by in ('response', 'status_lookup')),
  final                  boolean not null,
  raw_code               text,
  normalized_reason      text,
  failure_class          text,
  latency_ms             integer,
  estimated_fee_minor    bigint not null,
  fee_currency           text not null,
  pricing_version        text not null,
  registry_version       text not null,
  policy_version         text not null
);
create index routing_observations_time_idx on routing_observations (dataset, created_at);

create table model_versions (
  model_version         text primary key,
  estimator             text not null,
  params                jsonb not null,
  trained_as_of         timestamptz not null,
  window_from           timestamptz,
  window_to             timestamptz,
  training_observations integer not null,
  excluded_by_label     jsonb not null,
  data_sha256           text not null,
  counts                jsonb not null,
  created_at            timestamptz not null default now()
);

-- Decision trace: every candidate with its evidence, fee, contribution and exclusions.
create table routing_decisions (
  decision_id          text primary key check (decision_id ~ '^rdec_'),
  payment_id           text not null references payments,
  attempt_id           text references payment_attempts,
  strategy             text not null,
  policy_version       text not null,
  registry_version     text not null,
  pricing_book         text not null,
  model_version        text not null,
  fx_snapshot_id       text not null,
  selected_processor   text check (selected_processor in ('psp_a', 'psp_b', 'psp_c')),
  tie_break_rule       text not null,
  selection_propensity numeric(9, 8) not null check (selection_propensity between 0 and 1),
  candidates           jsonb not null,
  excluded             jsonb not null,
  created_at           timestamptz not null,
  check ((selected_processor is null) = (attempt_id is null))
);
create index routing_decisions_payment_idx on routing_decisions (payment_id);

create trigger routing_decisions_append_only before update or delete on routing_decisions
  for each row execute function railiq_forbid_mutation();
create trigger routing_observations_append_only before update or delete on routing_observations
  for each row execute function railiq_forbid_mutation();
create trigger pricing_agreements_immutable before update or delete on pricing_agreements
  for each row execute function railiq_forbid_mutation();
create trigger model_versions_immutable before update or delete on model_versions
  for each row execute function railiq_forbid_mutation();

alter table processors enable row level security;
alter table processor_accounts enable row level security;
alter table pricing_agreements enable row level security;
alter table routing_observations enable row level security;
alter table model_versions enable row level security;
alter table routing_decisions enable row level security;
revoke all on all tables in schema public from anon, authenticated;
