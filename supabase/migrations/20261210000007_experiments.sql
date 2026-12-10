-- M8: experiment results. Arms run in memory (ADR-041/042); only definitions, manifests and
-- per-arm, per-seed metrics are stored. Payments of an experiment are never written here.

create table experiments (
  experiment_id     text primary key check (experiment_id ~ '^exp_[a-z0-9_]+$'),
  merchant_id       text not null references merchants,
  environment       text not null check (environment in ('simulation', 'test', 'demo')),
  experiment_key    text not null,
  kind              text not null check (kind in ('reference', 'lab')),
  title             text not null,
  definition        jsonb not null,
  definition_sha256 text not null check (definition_sha256 ~ '^[0-9a-f]{64}$'),
  status            text not null check (status in ('running', 'completed', 'failed', 'cancelled')),
  manifest          jsonb not null default '{}',
  comparisons       jsonb not null default '[]',
  error             text,
  created_by        text not null,
  created_at        timestamptz not null,
  completed_at      timestamptz,
  check ((status = 'running') = (completed_at is null))
);
create index experiments_scope_idx on experiments (merchant_id, environment, created_at desc);

-- Identity and definition never change. Results may be written once, when the run leaves
-- 'running'; a finished experiment (including failed and cancelled ones) is immutable and never
-- deleted, so negative and unfinished results stay on record.
create function railiq_experiment_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'experiments are never deleted';
  end if;
  if old.status <> 'running' then
    raise exception 'a finished experiment is immutable';
  end if;
  if (new.experiment_id, new.merchant_id, new.environment, new.experiment_key, new.kind, new.title,
      new.definition, new.definition_sha256, new.created_by, new.created_at)
     is distinct from
     (old.experiment_id, old.merchant_id, old.environment, old.experiment_key, old.kind, old.title,
      old.definition, old.definition_sha256, old.created_by, old.created_at) then
    raise exception 'experiment identity is immutable';
  end if;
  return new;
end $$;
create trigger experiments_guard before update or delete on experiments
  for each row execute function railiq_experiment_guard();

create table experiment_arms (
  experiment_id     text not null references experiments,
  arm_id            text not null check (arm_id ~ '^[a-z0-9_]+$'),
  seed              integer not null check (seed >= 0),
  label             text not null,
  population_sha256 text not null check (population_sha256 ~ '^[0-9a-f]{64}$'),
  metrics           jsonb not null,
  http              jsonb not null default '{}',
  wall_ms           integer not null check (wall_ms >= 0),
  primary key (experiment_id, arm_id, seed)
);

create function railiq_append_only_arms() returns trigger language plpgsql as $$
begin
  raise exception 'experiment_arms are append-only';
end $$;
create trigger experiment_arms_append_only before update or delete on experiment_arms
  for each row execute function railiq_append_only_arms();

alter table experiments enable row level security;
alter table experiment_arms enable row level security;
revoke all on all tables in schema public from anon, authenticated;
