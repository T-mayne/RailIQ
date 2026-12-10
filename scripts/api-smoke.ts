/**
 * End-to-end smoke test against a running local server (`npm run dev`) and seeded database.
 *
 *   npm run smoke            # default http://localhost:3000
 *
 * Reads DATABASE_URL and RAILIQ_TEST_API_KEY from .env.local; prints statuses, never the key.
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
             count(*) filter (where a.attempt_id is not null and a.estimated_fee_minor is null)::int as attempts_without_fee
      from payments p
      left join payment_attempts a using (payment_id)
      left join routing_decisions d on d.payment_id = p.payment_id
      where p.order_id like ${`smoke_${run}_%`}`;
    return r;
  } finally {
    await db.end();
  }
}
