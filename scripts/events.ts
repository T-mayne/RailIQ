/**
 * Provider webhook events (M6 developer tooling):
 *   npm run events -- list [--status applied] [--limit 20]   # from the database
 *   npm run events -- dead                                     # dead-lettered events
 *   npm run events -- replay --provider psp_a --id evt_...     # re-run processing (running server)
 *
 * Payloads are stored redacted (allow-listed fields only). Replay is idempotent: applied and
 * ignored events are returned unchanged; failed, dead-lettered and conflict events are re-run.
 */
import { parseArgs } from "node:util";
import { PostgresPaymentStore } from "../lib/store/postgres.ts";
import type { ProviderEventStatus } from "../lib/store/types.ts";
import { readEnvLocal } from "./env-local.ts";
import { internalCall } from "./internal-call.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    status: { type: "string" },
    limit: { type: "string", default: "20" },
    provider: { type: "string" },
    id: { type: "string" },
  },
});
const cmd = positionals[0];
if (cmd === "replay") {
  if (!values.provider || !values.id) throw new Error("--provider and --id required");
  const r = await internalCall("/events/replay", {
    provider: values.provider,
    event_id: values.id,
  });
  console.log(JSON.stringify(r.json, null, 2));
} else if (cmd === "list" || cmd === "dead") {
  const store = PostgresPaymentStore.connect(readEnvLocal().DATABASE_URL!, { max: 1 });
  try {
    const statuses: ProviderEventStatus[] | undefined =
      cmd === "dead"
        ? ["dead_lettered"]
        : values.status
          ? [values.status as ProviderEventStatus]
          : undefined;
    const rows = await store.listProviderEvents({
      ...(statuses ? { statuses } : {}),
      limit: Number(values.limit),
    });
    for (const e of rows)
      console.log(
        `${e.received_at} ${e.provider_id} ${e.event_id} ${e.event_type} seq=${e.sequence} x${e.delivery_count} -> ${e.processing_status}` +
          (e.payment_id ? ` ${e.payment_id}` : "") +
          (e.last_error ? ` (${e.last_error})` : "") +
          (e.detail && (e.detail as { why?: string }).why
            ? ` [${(e.detail as { why: string }).why}]`
            : ""),
      );
    if (!rows.length) console.log("(none)");
    console.log(`webhook rejections: ${JSON.stringify(await store.countWebhookRejections())}`);
  } finally {
    await store.close();
  }
} else {
  console.error("usage: npm run events -- list|dead|replay (see scripts/events.ts)");
  process.exitCode = 1;
}
