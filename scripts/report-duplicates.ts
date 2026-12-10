/**
 * Duplicate-protection report (spec IDEM-06), from actual database records:
 *   npm run report:duplicates
 *
 * Three numbers that must not be conflated:
 *  - attempted: requests that WOULD have duplicated work (same key replayed, sent while in
 *    progress, reused with a different body, or a second payment for the same order), plus
 *    failovers RailIQ deliberately refused because the first outcome was unknown;
 *  - prevented: the subset that was stopped without new provider work (all of the above, by design);
 *  - actual: payments with more than one authorized attempt, or orders with more than one
 *    payment. Anything other than 0 is a defect.
 */
import { NOVACOMMERCE_V1 } from "../lib/config/merchant.ts";
import { PostgresPaymentStore } from "../lib/store/postgres.ts";
import { readEnvLocal } from "./env-local.ts";

const scope = { merchant_id: NOVACOMMERCE_V1.merchant_id, environment: "simulation" as const };
const store = PostgresPaymentStore.connect(readEnvLocal().DATABASE_URL!, { max: 1 });
try {
  const g = await store.countGuardEvents(scope);
  const actual = await store.countActualDuplicates(scope);
  const unresolved = await store.listUnresolved(scope);
  const attempted =
    g.idempotent_replay + g.idempotency_in_progress + g.idempotency_conflict + g.duplicate_order;
  console.log(
    JSON.stringify(
      {
        scope,
        duplicate_requests: {
          attempted,
          prevented: attempted,
          by_kind: {
            idempotent_replay: g.idempotent_replay,
            idempotency_in_progress: g.idempotency_in_progress,
            idempotency_conflict: g.idempotency_conflict,
            duplicate_order: g.duplicate_order,
          },
        },
        unsafe_failovers_refused: g.failover_blocked_unknown,
        stale_transitions_rejected: g.stale_transition_rejected,
        actual_duplicates: actual,
        unresolved_queue: {
          open: unresolved.filter((u) => u.status === "open").length,
          resolved: unresolved.filter((u) => u.status === "resolved").length,
          exhausted_manual_review: unresolved.filter((u) => u.status === "exhausted").length,
        },
      },
      null,
      2,
    ),
  );
  if (actual.payments_multi_authorized || actual.orders_multi_payment) process.exitCode = 1;
} finally {
  await store.close();
}
