import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  credentialRoutedTo,
  get,
  makeHarness,
  post,
  TEST_DATABASE_URL,
  type Harness,
} from "../fixtures/api.ts";

/**
 * Database-enforced invariants (the last line of defence if application code is wrong).
 * Runs only against a migrated local Postgres (`npm run test:db`).
 */
describe.skipIf(!TEST_DATABASE_URL)("Postgres schema invariants", () => {
  let h: Harness;
  let sql: postgres.Sql;

  beforeAll(async () => {
    h = await makeHarness("postgres");
    sql = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    const cred = credentialRoutedTo(h, "psp_a")!;
    for (const [id, idem] of [
      ["pay_db_auth", "db1"],
      ["pay_db_cap", "db2"],
    ] as const) {
      h.nextPaymentId(id);
      h.inject(id, "*", { kind: "approve" });
      const r = await h.handler(
        post(
          "/payments",
          h.key,
          {
            order_id: `o_${id}`,
            amount_minor: 2500,
            currency: "USD",
            credential_id: cred.credential_id,
          },
          idem,
        ),
      );
      expect(r.status).toBe(201);
    }
    expect(
      (await h.handler(post("/payments/pay_db_cap/capture", h.key, {}, "db2-cap"))).status,
    ).toBe(200);
  });
  afterAll(async () => {
    await sql.end();
    await h.close();
  });

  it("the API actually persisted to Postgres (payments, attempts, events, operations, captures)", async () => {
    const [c] = await sql`select
      (select count(*) from payments)::int payments,
      (select count(*) from payment_attempts where status = 'authorized')::int authorized,
      (select count(*) from payment_events)::int events,
      (select count(*) from operations where status = 'completed')::int ops,
      (select count(*) from captures where status = 'succeeded')::int captures`;
    // 2 × (created, route_selected, auth_authorized) + capture_started + capture_succeeded = 8
    expect(c).toEqual({ payments: 2, authorized: 2, events: 8, ops: 3, captures: 1 });
    const p = await (await h.handler(get("/payments/pay_db_cap", h.key))).json();
    expect(p).toMatchObject({ status: "captured", amount_captured_minor: 2500 });
  });

  const rejects = async (q: Promise<unknown>, pattern: RegExp) => {
    await expect(q).rejects.toThrow(pattern);
  };

  it("payment_events and audit_logs are append-only", async () => {
    await rejects(sql`update payment_events set type = 'tampered'`, /append-only/);
    await rejects(sql`delete from payment_events`, /append-only/);
    await sql`insert into audit_logs (actor, action, entity) values ('test', 'probe', 'x')`;
    await rejects(sql`delete from audit_logs`, /append-only/);
  });

  it("a payment can never have two authorized attempts", async () => {
    await rejects(
      sql`insert into payment_attempts (attempt_id, payment_id, attempt_index, processor_id,
            provider_operation_key, status, account_id, estimated_fee_minor, fee_currency,
            fee_breakdown, pricing_version, created_at, updated_at)
          values ('att_second', 'pay_db_auth', 2, 'psp_b', 'pay_db_auth:auth:2', 'authorized',
            'acct_nova_psp_b', 280, 'USD', '{}', 'test', now(), now())`,
      /payment_attempts_one_authorized_idx/,
    );
  });

  it("an attempt's fee estimate is immutable; routing decisions are append-only (M4)", async () => {
    await rejects(
      sql`update payment_attempts set estimated_fee_minor = estimated_fee_minor + 1
          where payment_id = 'pay_db_auth'`,
      /fee estimate of attempt .* is immutable/,
    );
    const [d] =
      await sql`select decision_id from routing_decisions where payment_id = 'pay_db_auth'`;
    expect(d).toBeDefined();
    await rejects(
      sql`update routing_decisions set strategy = 'x' where decision_id = ${d!.decision_id}`,
      /append-only/,
    );
    await rejects(
      sql`delete from routing_decisions where decision_id = ${d!.decision_id}`,
      /append-only/,
    );
  });

  it("pricing agreements for one account cannot overlap in time (M4)", async () => {
    const row = (id: string, from: string, to: string | null) => sql`
      insert into pricing_agreements (book_version, agreement_id, version, processor_id, account_id,
        success_pct_bps, success_fixed_usd_minor, cross_border_pct_bps, fx_pct_bps,
        failed_attempt_fixed_usd_minor, effective_from, effective_to)
      values ('test.book', ${id}, 1, 'psp_b', 'acct_nova_psp_b', 250, 30, 100, 100, 0, ${from}, ${to})`;
    await row("p1", "2026-01-01T00:00:00Z", "2026-11-20T00:00:00Z");
    await row("p2", "2026-11-20T00:00:00Z", null); // adjacent: allowed
    await rejects(
      row("p3", "2026-11-01T00:00:00Z", null),
      /conflicting key value violates exclusion constraint/,
    );
    await rejects(
      sql`update pricing_agreements set success_pct_bps = 1 where agreement_id = 'p1'`,
      /append-only/,
    );
  });

  it("M5: at most two attempts per payment (one V1 retry)", async () => {
    await rejects(
      sql`insert into payment_attempts (attempt_id, payment_id, attempt_index, processor_id,
            provider_operation_key, status, account_id, estimated_fee_minor, fee_currency,
            fee_breakdown, pricing_version, created_at, updated_at)
          values ('att_third', 'pay_db_cap', 3, 'psp_c', 'pay_db_cap:auth:3', 'confirmed_failure',
            'acct_nova_psp_c', 250, 'USD', '{}', 'test', now(), now())`,
      /payment_attempts_max_two/,
    );
  });

  it("M5: policies are immutable, forward-only, never deleted, one active per scope", async () => {
    const active = "pol_merchant_nova_simulation_v1";
    await rejects(
      sql`update routing_policies set retry_budget = 1 where policy_id = ${active}`,
      /content is immutable/,
    );
    await rejects(
      sql`update routing_policies set status = 'draft' where policy_id = ${active}`,
      /invalid policy lifecycle/,
    );
    await rejects(sql`delete from routing_policies where policy_id = ${active}`, /never deleted/);
    await rejects(
      sql`insert into routing_policies (policy_id, merchant_id, environment, version, status, strategy,
            margin_bps, allowed_processors, retry_budget, created_by, created_at, activated_by, activated_at)
          values ('pol_merchant_nova_simulation_v9', 'merchant_nova', 'simulation', 9, 'active',
            'least_cost', 3000, array['psp_a'], 0, 't', now(), 't', now())`,
      /routing_policies_one_active_idx/,
    );
    await rejects(
      sql`insert into routing_policies (policy_id, merchant_id, environment, version, status, strategy,
            margin_bps, allowed_processors, retry_budget, created_by, created_at)
          values ('pol_merchant_nova_simulation_v8', 'merchant_nova', 'simulation', 8, 'draft',
            'least_cost', 3000, array['psp_a'], 2, 't', now())`,
      /retry_budget_check/,
    );
    await rejects(
      sql`insert into routing_policies (policy_id, merchant_id, environment, version, status, strategy,
            margin_bps, allowed_processors, retry_budget, created_by, created_at)
          values ('pol_merchant_nova_simulation_v7', 'merchant_nova', 'simulation', 7, 'draft',
            'least_cost', 3000, array['psp_z'], 0, 't', now())`,
      /allowed_processors_check/,
    );
  });

  it("M5: guard events are append-only; one open unresolved item per payment and kind", async () => {
    await sql`insert into idempotency_guard_events (event_id, merchant_id, environment, kind, occurred_at)
      values ('grd_schema', 'merchant_nova', 'simulation', 'idempotent_replay', now())`;
    await rejects(
      sql`delete from idempotency_guard_events where event_id = 'grd_schema'`,
      /append-only/,
    );
    const row = (
      id: string,
    ) => sql`insert into unresolved_operations (item_id, merchant_id, environment,
        payment_id, kind, reason, status, checks, max_checks, next_check_at, created_at, updated_at)
      values (${id}, 'merchant_nova', 'simulation', 'pay_db_auth', 'verify_authorization', 'test',
        'open', 0, 3, now(), now(), now())`;
    await row("unr_schema1");
    await rejects(row("unr_schema2"), /unresolved_one_open_idx/);
    await rejects(
      sql`update unresolved_operations set checks = 4 where item_id = 'unr_schema1'`,
      /check/,
    );
  });

  it("captures can never exceed the authorized amount", async () => {
    await rejects(
      sql`insert into captures (capture_id, payment_id, attempt_id, provider_operation_key, amount_minor,
            currency, status, created_at, updated_at)
          select 'cap_over', payment_id, active_attempt_id, 'over:1', 2501, 'USD', 'succeeded', now(), now()
          from payments where payment_id = 'pay_db_auth'`,
      /exceeds authorized amount/,
    );
  });

  it("captured amount only exists in captured/refund states, and never exceeds the amount", async () => {
    await rejects(
      sql`update payments set amount_captured_minor = 100 where payment_id = 'pay_db_auth'`,
      /check/,
    );
    await rejects(
      sql`update payments set amount_captured_minor = 999999 where payment_id = 'pay_db_cap'`,
      /check/,
    );
  });

  it("rejects invalid statuses, non-positive amounts, duplicate orders and duplicate idempotency keys", async () => {
    await rejects(
      sql`update payments set status = 'settled_magically' where payment_id = 'pay_db_auth'`,
      /check/,
    );
    await rejects(
      sql`update payments set amount_minor = 0 where payment_id = 'pay_db_auth'`,
      /check/,
    );
    await rejects(
      sql`insert into payments select 'pay_dup_order', merchant_id, environment, order_id, credential_id, amount_minor,
            currency, capture_method, 'routing', null, null, null, 0, policy_version, now(), now()
          from payments where payment_id = 'pay_db_auth'`,
      /payments_merchant_id_environment_order_id_key/,
    );
    await rejects(
      sql`insert into operations (operation_id, merchant_id, environment, operation_type, idempotency_key,
            request_hash, status, created_at)
          select 'op_dup', merchant_id, environment, operation_type, idempotency_key, request_hash, 'in_progress', now()
          from operations limit 1`,
      /unique constraint "operations_merchant_id_environment_operation_type/,
    );
  });

  it("Supabase public roles cannot read any table (RLS on, privileges revoked)", async () => {
    const rows = await sql`
      select c.relname, c.relrowsecurity,
             has_table_privilege('anon', c.oid, 'select') anon_select,
             has_table_privilege('authenticated', c.oid, 'select') auth_select
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`;
    expect(rows.length).toBe(19);
    for (const r of rows)
      expect(r).toMatchObject({ relrowsecurity: true, anon_select: false, auth_select: false });
  });

  it("no table has a column that could hold card data", async () => {
    const cols = await sql`select table_name, column_name from information_schema.columns
      where table_schema = 'public' and column_name ~* '(pan|card_number|cvv|cvc|expiry|exp_month|exp_year)'`;
    expect(cols).toEqual([]);
  });
});
