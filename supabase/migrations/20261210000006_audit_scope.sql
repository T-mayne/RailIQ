-- RailIQ M7b: console operations are audited per merchant workspace.
-- audit_logs stays append-only (trigger from migration 1); these columns only add scope so the
-- console can list "who changed what" for one merchant + environment.
alter table audit_logs add column merchant_id text references merchants;
alter table audit_logs add column environment text
  check (environment is null or environment in ('simulation', 'sandbox'));
create index audit_logs_scope_idx on audit_logs (merchant_id, environment, at desc);

-- Breaker transitions belong to the run whose clock produced them (live server vs populate on
-- virtual time), so the console's incident log shows only the live server's history.
alter table circuit_breaker_events add column run_id text references runs;
create index circuit_breaker_events_run_idx on circuit_breaker_events (run_id, occurred_at desc);
