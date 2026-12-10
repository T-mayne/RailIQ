-- M6: processor health, circuit breakers and provider webhook ingestion (ADR-031..033).

-- A payment that failed WITHOUT any attempt (no eligible / no healthy route) no longer holds
-- its order_id, so the merchant can retry the order once routes recover.
alter table payments drop constraint payments_merchant_id_environment_order_id_key;
create unique index payments_order_executed_idx on payments (merchant_id, environment, order_id)
  where not (status = 'failed' and active_attempt_id is null);

alter table payment_events drop constraint payment_events_source_check;
alter table payment_events add constraint payment_events_source_check
  check (source in ('api', 'provider_result', 'status_verification', 'recovery', 'provider_webhook'));

-- Health evidence used by the decision (breaker states, probes, block reasons).
alter table routing_decisions add column health jsonb;

-- Provider webhook events: durable receipt BEFORE acknowledgement; dedupe by (provider, event).
create table provider_events (
  provider_id            text not null check (provider_id in ('psp_a', 'psp_b', 'psp_c')),
  event_id               text not null,
  event_type             text not null,
  provider_reference     text not null,
  provider_operation_key text not null,
  sequence               integer not null check (sequence >= 1),
  payload                jsonb not null,
  received_at            timestamptz not null,
  signature_timestamp    timestamptz not null,
  delivery_count         integer not null default 1 check (delivery_count >= 1),
  merchant_id            text references merchants,
  environment            text check (environment in ('simulation', 'sandbox')),
  payment_id             text references payments,
  attempt_id             text references payment_attempts,
  processing_status      text not null check (processing_status in ('received', 'applied',
                           'ignored_already_applied', 'ignored_stale', 'ignored_unsupported',
                           'conflict', 'failed', 'dead_lettered')),
  processing_attempts    integer not null default 0 check (processing_attempts >= 0),
  next_attempt_at        timestamptz,
  last_error             text,
  detail                 jsonb not null default '{}',
  processed_at           timestamptz,
  primary key (provider_id, event_id)
);
create index provider_events_due_idx on provider_events (next_attempt_at)
  where processing_status in ('received', 'failed');
create index provider_events_reference_idx on provider_events (provider_id, provider_reference);
-- Identity and content of a received event never change; only processing fields do.
create function railiq_provider_event_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'provider_events rows are never deleted';
  end if;
  if (new.provider_id, new.event_id, new.event_type, new.provider_reference,
      new.provider_operation_key, new.sequence, new.payload, new.received_at)
     is distinct from
     (old.provider_id, old.event_id, old.event_type, old.provider_reference,
      old.provider_operation_key, old.sequence, old.payload, old.received_at) then
    raise exception 'provider event % content is immutable', old.event_id;
  end if;
  return new;
end $$;
create trigger provider_events_guard before update or delete on provider_events
  for each row execute function railiq_provider_event_guard();

-- Rejected deliveries (bad signature, unknown provider...): counted, body never stored.
create table webhook_rejections (
  rejection_id text primary key,
  provider_id  text not null,
  reason       text not null,
  received_at  timestamptz not null
);
create trigger webhook_rejections_append_only before update or delete on webhook_rejections
  for each row execute function railiq_forbid_mutation();

-- Every circuit-breaker transition with the window that caused it. Append-only.
create table circuit_breaker_events (
  event_id       text primary key check (event_id ~ '^brk_'),
  processor_id   text not null check (processor_id in ('psp_a', 'psp_b', 'psp_c')),
  account_id     text not null,
  region         text not null,
  scope          text not null,
  config_version text not null,
  from_state     text not null check (from_state in ('closed', 'open', 'half_open')),
  to_state       text not null check (to_state in ('closed', 'open', 'half_open')),
  reason         text not null,
  window_counts  jsonb not null,
  cooldown_ms    integer not null check (cooldown_ms >= 0),
  occurred_at    timestamptz not null,
  check (from_state <> to_state)
);
create index circuit_breaker_events_time_idx on circuit_breaker_events (occurred_at desc);
create trigger circuit_breaker_events_append_only before update or delete on circuit_breaker_events
  for each row execute function railiq_forbid_mutation();

-- Per-minute health aggregates per scope (analytics in M7). Append-only.
create table health_windows (
  scope           text not null,
  minute          timestamptz not null,
  processor_id    text not null check (processor_id in ('psp_a', 'psp_b', 'psp_c')),
  account_id      text not null,
  region          text not null,
  requests        integer not null check (requests >= 0),
  technical       integer not null check (technical >= 0),
  timeouts        integer not null check (timeouts >= 0),
  issuer_declines integer not null check (issuer_declines >= 0),
  p50_ms          integer,
  p95_ms          integer,
  p99_ms          integer,
  primary key (scope, minute),
  check (technical + timeouts + issuer_declines <= requests)
);
create trigger health_windows_append_only before update or delete on health_windows
  for each row execute function railiq_forbid_mutation();

alter table provider_events enable row level security;
alter table webhook_rejections enable row level security;
alter table circuit_breaker_events enable row level security;
alter table health_windows enable row level security;
revoke all on all tables in schema public from anon, authenticated;
