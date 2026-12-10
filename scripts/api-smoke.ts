/**
 * End-to-end smoke test against a running local server (`npm run dev`) and seeded database.
 *
 *   npm run smoke            # default http://localhost:3000
 *
 * Reads DATABASE_URL, RAILIQ_TEST_API_KEY and RAILIQ_ADMIN_TOKEN from .env.local; prints
 * statuses, never secrets. M5 adds forced failover, a lost response and authentication resume,
 * armed through the simulation-only internal endpoint.
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const env = Object.fromEntries(
  readFileSync(".env.local", "utf8")
    .split("\n")
    .filter((l) => l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const base = process.argv[2] ?? "http://localhost:3000";
const key = env.RAILIQ_TEST_API_KEY!;
const sql = postgres(env.DATABASE_URL!, { max: 1 });
const creds = await sql`select credential_id from credentials
  where status = 'active' and 'psp_a' = any(compatible_providers) and card_network <> 'amex'
    and token_type <> 'psp_token' order by credential_id limit 25`;
await sql.end();

const run = Date.now().toString(36);
const call = async (method: string, path: string, body?: unknown, idem?: string) => {
  const r = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "x-correlation-id": `smoke_${run}`,
      ...(idem ? { "idempotency-key": idem } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await r.json()) as Record<string, unknown> & { error?: { code: string } };
  return { http: r.status, json, replayed: r.headers.get("idempotent-replayed") === "true" };
};

const results: Record<string, unknown>[] = [];
const created: string[] = [];
for (let i = 0; i < creds.length; i++) {
  const body = {
    order_id: `smoke_${run}_${i}`,
    amount_minor: 1000 + i * 137,
    currency: "USD",
    credential_id: creds[i]!.credential_id,
  };
  const r = await call("POST", "/payments", body, `smoke_${run}_${i}`);
  created.push(String(r.json.id ?? r.json.error?.code));
  results.push({
    step: `create ${i}`,
    http: r.http,
    status: r.json.status ?? r.json.error?.code,
    processor: r.json.processor,
  });
}
const firstAuthorized = results.findIndex((x) => x.status === "authorized");
const id = created[firstAuthorized]!;
const replay = await call(
  "POST",
  "/payments",
  {
    order_id: `smoke_${run}_${firstAuthorized}`,
    amount_minor: 1000 + firstAuthorized * 137,
    currency: "USD",
    credential_id: creds[firstAuthorized]!.credential_id,
  },
  `smoke_${run}_${firstAuthorized}`,
);
const conflict = await call(
  "POST",
  "/payments",
  {
    order_id: "different",
    amount_minor: 1,
    currency: "USD",
    credential_id: creds[0]!.credential_id,
  },
  `smoke_${run}_${firstAuthorized}`,
);
const fetched = await call("GET", `/payments/${id}`);
const attempts = await call("GET", `/payments/${id}/attempts`);
const capture = await call("POST", `/payments/${id}/capture`, {}, `smoke_${run}_cap`);
const doubleCapture = await call("POST", `/payments/${id}/capture`, {}, `smoke_${run}_cap2`);
const secondAuthorized = results.findIndex(
  (x, i) => i > firstAuthorized && x.status === "authorized",
);
const cancel = await call(
  "POST",
  `/payments/${created[secondAuthorized]}/cancel`,
  {},
  `smoke_${run}_can`,
);
const unauth = await fetch(`${base}/api/v1/payments/${id}`).then((r) => r.status);

// ---- M5: simulated faults armed through the admin-only internal endpoint (simulation only).
const admin = async (path: string, body?: unknown) => {
  const r = await fetch(`${base}/api/internal${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RAILIQ_ADMIN_TOKEN}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { http: r.status, json: (await r.json()) as Record<string, unknown> };
};
const m5Create = (n: string, i: number) =>
  call(
    "POST",
    "/payments",
    {
      order_id: `smoke_${run}_${n}`,
      amount_minor: 4200,
      currency: "USD",
      credential_id: creds[i]!.credential_id,
    },
    `smoke_${run}_${n}`,
  );
const attemptsOf = async (pid: unknown) =>
  (
    (await call("GET", `/payments/${pid}/attempts`)).json.data as Array<{
      processor: string;
      status: string;
      attempt_context: string;
    }>
  ).map((a) => `${a.processor}:${a.status}:${a.attempt_context}`);

await admin("/simulation/faults", { provider: "*", kind: "technical_failure" });
const failover = await m5Create("failover", 1);
const failoverAttempts = await attemptsOf(failover.json.id);

await admin("/simulation/faults", { provider: "*", kind: "approved_then_response_lost" });
const lost = await m5Create("lost", 2);
const lostAttempts = await attemptsOf(lost.json.id);
const lostVerified = await call("GET", `/payments/${lost.json.id}`);

await admin("/simulation/faults", { provider: "*", kind: "authentication_required" });
const sca = await m5Create("sca", 3);
const scaDone = await call(
  "POST",
  `/payments/${sca.json.id}/authentication`,
  { simulated_result: "succeeded" },
  `smoke_${run}_sca_auth`,
);
const scaReplay = await call(
  "POST",
  `/payments/${sca.json.id}/authentication`,
  { simulated_result: "succeeded" },
  `smoke_${run}_sca_auth`,
);
const recovery = await admin("/recover");

// ---- M6: webhook resolution of a lost response (background worker delivers the event).
await admin("/simulation/faults", { provider: "*", kind: "approved_then_response_lost" });
const hooked = await m5Create("hooked", 4);
const hookDb = postgres(env.DATABASE_URL!, { max: 1 });
// Poll (<= 45 s): simulated provider-side lag + delivery delay + 5 s worker interval.
const hookStart = Date.now();
while (Date.now() - hookStart < 45_000) {
  const [row] =
    await hookDb`select status from payments where payment_id = ${String(hooked.json.id)}`;
  if (row?.status !== "unknown") break;
  await new Promise((r) => setTimeout(r, 1_000));
}
const hookWaitMs = Date.now() - hookStart;
const hookEvents =
  await hookDb`select event_type, processing_status, delivery_count from provider_events
  where payment_id = ${String(hooked.json.id)} order by received_at`;
const [hookPayment] =
  await hookDb`select status from payments where payment_id = ${String(hooked.json.id)}`;
const hookSources = await hookDb`select source, new_status from payment_events
  where payment_id = ${String(hooked.json.id)} order by occurred_at`;
await hookDb.end();

// ---- M6: live circuit breaker. Outage on PSP B, drive traffic, observe exclusion, recover.
const breakerCreds = await (async () => {
  const db = postgres(env.DATABASE_URL!, { max: 1 });
  try {
    return await db`select credential_id from credentials where status = 'active'
      and token_type <> 'psp_token' and 'psp_b' = any(compatible_providers)
      and issuer_country in ('US', 'GB', 'DE') and card_network <> 'amex' order by credential_id limit 120`;
  } finally {
    await db.end();
  }
})();
const outage = await admin("/simulation/scenario", {
  provider: "psp_b",
  preset: "outage",
  duration_s: 600,
});
const bTally: Record<string, number> = {};
for (let i = 0; i < breakerCreds.length; i++) {
  const r = await call(
    "POST",
    "/payments",
    {
      order_id: `smoke_${run}_brk_${i}`,
      amount_minor: 5000,
      currency: "USD",
      credential_id: breakerCreds[i]!.credential_id,
    },
    `smoke_${run}_brk_${i}`,
  );
  bTally[String(r.json.status ?? r.json.error?.code)] =
    (bTally[String(r.json.status ?? r.json.error?.code)] ?? 0) + 1;
}
const healthDuring = await admin("/health");
const blockedProbe = await call(
  "POST",
  "/payments",
  {
    order_id: `smoke_${run}_brk_after`,
    amount_minor: 5000,
    currency: "USD",
    credential_id: breakerCreds[0]!.credential_id,
  },
  `smoke_${run}_brk_after`,
);
const blockedDecision = (
  (await call("GET", `/payments/${blockedProbe.json.id}/attempts`)).json
    .routing_decisions as Array<{
    excluded: Array<{ processor_id: string; reason: string }>;
    health: Record<string, { allowed: boolean; blocked_by: unknown }> | null;
  }>
)[0];
const cleared = await admin("/simulation/scenario", { preset: "clear" });
await new Promise((r) => setTimeout(r, 32_000)); // cooldown (30 s) before half-open probes
for (let i = 0; i < 40; i++)
  await call(
    "POST",
    "/payments",
    {
      order_id: `smoke_${run}_rec_${i}`,
      amount_minor: 5000,
      currency: "USD",
      credential_id: breakerCreds[i]!.credential_id,
    },
    `smoke_${run}_rec_${i}`,
  );
const healthAfter = await admin("/health");
const bScopes = (h: { json: Record<string, unknown> }) =>
  ((h.json.scopes as Array<{ scope: string; state: string; ramp_fraction: number | null }>) ?? [])
    .filter((s) => s.scope.includes("psp_b"))
    .map((s) => `${s.scope}:${s.state}${s.ramp_fraction !== null ? `@${s.ramp_fraction}` : ""}`);
const noAdmin = await fetch(`${base}/api/internal/recover`, { method: "POST" }).then(
  (r) => r.status,
);

const tally: Record<string, number> = {};
for (const r of results) tally[String(r.status)] = (tally[String(r.status)] ?? 0) + 1;
console.log(
  JSON.stringify(
    {
      base,
      creates: { count: results.length, by_status: tally },
      replay: { http: replay.http, replayed: replay.replayed, same_id: replay.json.id === id },
      conflict: { http: conflict.http, code: conflict.json.error?.code },
      get: { http: fetched.http, status: fetched.json.status },
      attempts: {
        http: attempts.http,
        count: (attempts.json.data as unknown[]).length,
        estimated_fee_minor: (attempts.json.data as Array<{ estimated_fee_minor: number }>)[0]
          ?.estimated_fee_minor,
        decision: (() => {
          const [d] = attempts.json.routing_decisions as Array<{
            selected_processor: string;
            candidates: Array<{
              processor: string;
              predicted_approval: number;
              expected_contribution_minor: number;
            }>;
            versions: Record<string, string>;
          }>;
          return (
            d && {
              selected: d.selected_processor,
              model: d.versions.model,
              candidates: d.candidates.map(
                (c) =>
                  `${c.processor} p=${c.predicted_approval} E=${c.expected_contribution_minor}`,
              ),
            }
          );
        })(),
      },
      capture: {
        http: capture.http,
        status: capture.json.status,
        captured: capture.json.amount_captured_minor,
      },
      double_capture: { http: doubleCapture.http, code: doubleCapture.json.error?.code },
      cancel: { http: cancel.http, status: cancel.json.status },
      no_key: { http: unauth },
      m5_failover: {
        http: failover.http,
        status: failover.json.status,
        attempts: failoverAttempts,
      },
      m5_lost_response: {
        http: lost.http,
        status: lost.json.status,
        attempts: lostAttempts,
        after_status_lookup: lostVerified.json.status,
      },
      m5_authentication: {
        first: sca.json.status,
        next_action: (sca.json.next_action as { type?: string } | undefined)?.type,
        resumed: { http: scaDone.http, status: scaDone.json.status },
        replay: { http: scaReplay.http, replayed: scaReplay.replayed },
        attempts: await attemptsOf(sca.json.id),
      },
      m5_recovery_run: recovery,
      m5_internal_without_token: { http: noAdmin },
      m6_webhook: {
        create: { http: hooked.http, status: hooked.json.status },
        provider_events: hookEvents,
        payment_now: hookPayment?.status,
        waited_ms: hookWaitMs,
        payment_event_sources: hookSources.map((e) => `${e.source}:${e.new_status}`),
      },
      m6_breaker: {
        outage_started: Boolean(outage.json.started),
        payments_during_outage: bTally,
        psp_b_scopes_during: bScopes(healthDuring),
        next_payment: {
          http: blockedProbe.http,
          status: blockedProbe.json.status,
          processor: blockedProbe.json.processor,
        },
        next_payment_psp_b_excluded:
          blockedDecision?.excluded.find((x) => x.processor_id === "psp_b")?.reason ?? null,
        next_payment_psp_b_health: blockedDecision?.health?.psp_b ?? null,
        cleared: cleared.json.cleared,
        psp_b_scopes_after_recovery_traffic: bScopes(healthAfter),
        recent_transitions: (
          (healthAfter.json.recent_transitions as Array<{
            scope: string;
            from: string;
            to: string;
            reason: string;
          }>) ?? []
        )
          .filter((t) => t.scope.includes("psp_b"))
          .map((t) => `${t.scope} ${t.from}->${t.to} (${t.reason})`)
          .reverse(),
      },
      database: await reconcile(),
    },
    null,
    2,
  ),
);

/** Every attempt of this run has exactly one decision naming its processor; no stuck intents. */
async function reconcile() {
  const db = postgres(env.DATABASE_URL!, { max: 1 });
  try {
    const [r] = await db`
      select count(distinct p.payment_id)::int as payments,
             count(a.attempt_id)::int as attempts,
             count(d.decision_id)::int as decisions,
             count(*) filter (where d.decision_id is not null and a.attempt_id is not null
                              and d.selected_processor = a.processor_id)::int as decision_matches_attempt,
             count(*) filter (where a.status = 'intent_recorded')::int as stuck_intents,
             count(*) filter (where a.attempt_id is not null and a.estimated_fee_minor is null)::int as attempts_without_fee,
             (select count(*)::int from (select payment_id from payment_attempts
                where status in ('authorized', 'captured') group by payment_id having count(*) > 1) x) as multi_authorized_payments
      from payments p
      left join payment_attempts a using (payment_id)
      left join routing_decisions d on d.attempt_id = a.attempt_id
      where p.order_id like ${`smoke_${run}_%`}`;
    return r;
  } finally {
    await db.end();
  }
}
