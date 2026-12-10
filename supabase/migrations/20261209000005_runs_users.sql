-- M7a: data runs (dashboard scope, reused by M8 experiments) and synthetic demo users (roles).

create table runs (
  run_id       text primary key check (run_id ~ '^run_[a-z0-9_]+$'),
  merchant_id  text not null references merchants,
  environment  text not null check (environment in ('simulation', 'test', 'demo')),
  kind         text not null check (kind in ('live', 'populate', 'experiment')),
  label        text not null,
  scenario     text,
  seed         text,
  manifest     jsonb not null default '{}',
  created_at   timestamptz not null,
  completed_at timestamptz
);
create index runs_scope_idx on runs (merchant_id, environment, created_at desc);

-- A run's identity and manifest are immutable; only completion may be recorded; never deleted.
create function railiq_run_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'runs are never deleted';
  end if;
  if (new.run_id, new.merchant_id, new.environment, new.kind, new.label, new.scenario, new.seed, new.created_at)
     is distinct from
     (old.run_id, old.merchant_id, old.environment, old.kind, old.label, old.scenario, old.seed, old.created_at)
     or (old.completed_at is not null and new.manifest is distinct from old.manifest) then
    raise exception 'run identity is immutable';
  end if;
  return new;
end $$;
create trigger runs_guard before update or delete on runs
  for each row execute function railiq_run_guard();

alter table payments add column run_id text references runs;
create index payments_run_idx on payments (merchant_id, environment, run_id, created_at);

-- Each run has its own clock (populate and experiments use virtual time), so recovery must only
-- touch its own run's operations: a wall-clock server would otherwise see a virtual-time lease as
-- long expired and take it over mid-request (found live during M7a populate).
alter table operations add column run_id text references runs;
create index operations_run_expired_idx on operations (run_id, lease_expires_at)
  where status = 'in_progress';

-- Synthetic demo users for local sign-in (no passwords; local only — real auth in M14).
create table app_users (
  user_id      text primary key check (user_id ~ '^usr_[a-z0-9_]+$'),
  merchant_id  text not null references merchants,
  environment  text not null check (environment in ('simulation', 'test', 'demo')),
  display_name text not null,
  role         text not null check (role in ('viewer', 'analyst', 'admin')),
  created_at   timestamptz not null,
  disabled_at  timestamptz
);

alter table runs enable row level security;
alter table app_users enable row level security;
revoke all on all tables in schema public from anon, authenticated;
