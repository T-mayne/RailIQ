-- M5: routing policies, retry evidence, execution leases, unresolved queue, duplicate guard
-- events. Requires a fresh database (npm run db:reset) like migration 2.

-- Versioned routing policies. Content is immutable; only the lifecycle columns may change,
-- and only forward (draft -> active -> archived).
create table routing_policies (
  policy_id          text primary key check (policy_id ~ '^pol_'),
  merchant_id        text not null references merchants,
  environment        text not null check (environment in ('simulation', 'sandbox')),
  version            integer not null check (version >= 1),
  status             text not null check (status in ('draft', 'active', 'archived')),
  strategy           text not null check (strategy in ('static_primary', 'static_failover',
                       'round_robin', 'least_cost', 'highest_approval', 'lowest_latency',
                       'expected_contribution')),
  margin_bps         integer not null check (margin_bps between 0 and 10000),
  allowed_processors text[] not null check (cardinality(allowed_processors) > 0
                       and allowed_processors <@ array['psp_a', 'psp_b', 'psp_c']::text[]),
  processor_rules    jsonb not null default '[]',
  retry_budget       integer not null check (retry_budget in (0, 1)),
  notes              text,
  based_on           text references routing_policies,
  created_by         text not null,
  created_at         timestamptz not null,
  activated_by       text,
  activated_at       timestamptz,
  archived_at        timestamptz,
  unique (merchant_id, environment, version),
  check (status = 'draft' or activated_at is not null),
  check (status <> 'archived' or archived_at is not null)
);
-- At most one active policy per merchant + environment.
create unique index routing_policies_one_active_idx
  on routing_policies (merchant_id, environment) where status = 'active';

create function railiq_policy_lifecycle_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'routing_policies rows are never deleted';
  end if;
  if (new.policy_id, new.merchant_id, new.environment, new.version, new.strategy, new.margin_bps,
      new.allowed_processors, new.processor_rules, new.retry_budget, new.notes, new.based_on,
      new.created_by, new.created_at)
     is distinct from
     (old.policy_id, old.merchant_id, old.environment, old.version, old.strategy, old.margin_bps,
      old.allowed_processors, old.processor_rules, old.retry_budget, old.notes, old.based_on,
      old.created_by, old.created_at) then
    raise exception 'policy % content is immutable; create a new version', old.policy_id;
  end if;
  if not ((old.status = 'draft' and new.status in ('draft', 'active'))
          or (old.status = 'active' and new.status in ('active', 'archived'))
          or (old.status = 'archived' and new.status = 'archived')) then
    raise exception 'invalid policy lifecycle % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;
create trigger routing_policies_lifecycle before update or delete on routing_policies
  for each row execute function railiq_policy_lifecycle_only();

-- Retry evidence on attempts and decisions; authentication resume id.
alter table payment_attempts
  add column attempt_context   text not null default 'first_attempt'
                               check (attempt_context in ('first_attempt', 'retry')),
  add column authentication_id text;
-- V1: at most one additional authorization attempt per payment.
alter table payment_attempts add constraint payment_attempts_max_two check (attempt_index <= 2);

alter table routing_decisions
  add column attempt_context text not null default 'first_attempt'
                             check (attempt_context in ('first_attempt', 'retry')),
  add column retry           jsonb;

alter table payment_events drop constraint payment_events_source_check;
alter table payment_events add constraint payment_events_source_check
  check (source in ('api', 'provider_result', 'status_verification', 'recovery'));

-- Execution leases on operations; payment_id is linked when the payment is created.
alter table operations
  add column lease_owner      text,
  add column lease_expires_at timestamptz;
alter table operations drop constraint if exists operations_operation_type_check;
alter table operations add constraint operations_operation_type_check
  check (operation_type in ('payment.create', 'payment.capture', 'payment.cancel',
                            'payment.authenticate'));
create index operations_expired_lease_idx on operations (lease_expires_at)
  where status = 'in_progress';

-- Unresolved-operations queue: bounded re-verification with backoff.
create table unresolved_operations (
  item_id       text primary key check (item_id ~ '^unr_'),
  merchant_id   text not null references merchants,
  environment   text not null check (environment in ('simulation', 'sandbox')),
  payment_id    text not null references payments,
  kind          text not null check (kind in ('verify_authorization', 'verify_capture', 'verify_cancel')),
  reason        text not null,
  status        text not null check (status in ('open', 'resolved', 'exhausted')),
  checks        integer not null default 0 check (checks >= 0),
  max_checks    integer not null check (max_checks >= 1),
  next_check_at timestamptz not null,
  resolution    text,
  created_at    timestamptz not null,
  updated_at    timestamptz not null,
  check (checks <= max_checks)
);
create unique index unresolved_one_open_idx on unresolved_operations (payment_id, kind)
  where status = 'open';
create index unresolved_due_idx on unresolved_operations (next_check_at) where status = 'open';

-- Duplicate-protection evidence (attempted/prevented duplicates). Append-only.
create table idempotency_guard_events (
  event_id       text primary key check (event_id ~ '^grd_'),
  merchant_id    text not null references merchants,
  environment    text not null check (environment in ('simulation', 'sandbox')),
  kind           text not null check (kind in ('idempotent_replay', 'idempotency_in_progress',
                   'idempotency_conflict', 'duplicate_order', 'failover_blocked_unknown',
                   'stale_transition_rejected')),
  payment_id     text,
  operation_type text,
  detail         jsonb not null default '{}',
  occurred_at    timestamptz not null
);
create index guard_events_scope_idx on idempotency_guard_events (merchant_id, environment, kind);
create trigger idempotency_guard_events_append_only before update or delete on idempotency_guard_events
  for each row execute function railiq_forbid_mutation();

alter table routing_policies enable row level security;
alter table unresolved_operations enable row level security;
alter table idempotency_guard_events enable row level security;
revoke all on all tables in schema public from anon, authenticated;
