import { z } from "zod";
import {
  applyFilter,
  approvalHeatmap,
  BREAKDOWN_DIMENSIONS,
  feeBreakdown,
  latencyHistogram,
  breakdown,
  declineBreakdown,
  PREDICATES,
  processorBreakdown,
  summarize,
  trafficShare,
  type AnalyticsContext,
  type AnalyticsFilter,
  type DrillPredicate,
} from "../analytics/compute.ts";
import { METRICS } from "../analytics/definitions.ts";
import type { PaymentFact } from "../analytics/facts.ts";
import { REGION_OF } from "../estimation/observations.ts";
import type { Clock } from "../clock.ts";
import type { FxSnapshot } from "../money/fx.ts";
import type { PaymentStore, Scope } from "../store/types.ts";
import { ApiError, respond, type Ctx } from "./http.ts";

/**
 * Read API for the dashboard and integrations (M7, spec §17/§21). Every response is computed
 * from one scoped fact query and the central metric functions, so KPIs, breakdowns and the
 * drill-down transaction list always come from the same rows.
 */
export interface ReadApiDeps {
  store: PaymentStore;
  fx: FxSnapshot;
  clock: Clock;
  marginBpsFor: (scope: Scope) => number;
}

const iso = z.iso.datetime();
const FilterQuery = z
  .object({
    from: iso.optional(),
    to: iso.optional(),
    run_id: z
      .string()
      .regex(/^run_[a-z0-9_]+$/)
      .optional(),
    processor: z.enum(["psp_a", "psp_b", "psp_c"]).optional(),
    status: z
      .string()
      .regex(/^[a-z_]{1,40}$/)
      .optional(),
    failure_reason: z
      .string()
      .regex(/^[a-z_]{1,60}$/)
      .optional(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    region: z.enum(["NA", "EU", "LATAM", "APAC", "AFRICA"]).optional(),
    network: z.enum(["visa", "mastercard", "amex"]).optional(),
    funding_type: z.enum(["credit", "debit", "prepaid"]).optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    strategy: z
      .string()
      .regex(/^[a-z_]{1,40}$/)
      .optional(),
    policy_version: z
      .string()
      .regex(/^pol_[a-z0-9_]+$/)
      .optional(),
    min_amount: z.coerce.number().int().min(0).optional(),
    max_amount: z.coerce.number().int().min(0).optional(),
    q: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{1,100}$/)
      .optional(),
  })
  .strict();

const ListQuery = FilterQuery.extend({
  drill: z.enum(Object.keys(PREDICATES) as [DrillPredicate, ...DrillPredicate[]]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  cursor: z.string().regex(/^\d+$/).optional(),
  format: z.enum(["json", "csv"]).default("json"),
});

function parseQuery<T>(schema: z.ZodType<T>, url: URL, extra: string[] = []): T {
  const raw: Record<string, string> = {};
  for (const [k, v] of url.searchParams) if (v !== "" && !extra.includes(k)) raw[k] = v;
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new ApiError(400, "validation_error", "Query failed validation", false, null, {
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}

const filterOf = (q: z.infer<typeof FilterQuery>): AnalyticsFilter =>
  Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)) as AnalyticsFilter;

function paymentListRow(f: PaymentFact) {
  const first = f.attempts.find((a) => a.attempt_index === 1);
  const last = f.attempts.at(-1);
  return {
    id: f.payment_id,
    order_id: f.order_id,
    amount_minor: f.amount_minor,
    currency: f.currency,
    status: f.status,
    failure_reason: f.failure_reason,
    issuer_country: f.issuer_country,
    region: REGION_OF[f.issuer_country],
    card_network: f.card_network,
    funding_type: f.funding_type,
    first_processor: first?.processor_id ?? null,
    final_processor: f.processor_id ?? last?.processor_id ?? null,
    attempts: f.attempts.length,
    recovered_by_retry: PREDICATES.recovered(f),
    estimated_fee_minor: f.attempts.reduce((s, a) => s + a.estimated_fee_minor, 0),
    fee_currency: first?.fee_currency ?? null,
    amount_captured_minor: f.amount_captured_minor,
    strategy: f.strategy,
    policy_version: f.policy_version,
    run_id: f.run_id,
    created_at: f.created_at,
  };
}

const CSV_COLUMNS = [
  "id",
  "order_id",
  "amount_minor",
  "currency",
  "status",
  "failure_reason",
  "issuer_country",
  "card_network",
  "funding_type",
  "first_processor",
  "final_processor",
  "attempts",
  "recovered_by_retry",
  "estimated_fee_minor",
  "fee_currency",
  "amount_captured_minor",
  "strategy",
  "policy_version",
  "run_id",
  "created_at",
] as const;

/** RFC 4180 quoting; neutralises spreadsheet formula injection. */
function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function createReadApi(deps: ReadApiDeps) {
  const ctxFor = (scope: Scope): AnalyticsContext => ({
    fx: deps.fx,
    reporting_currency: "USD",
    margin_bps: deps.marginBpsFor(scope),
  });

  async function loadFacts(scope: Scope, filter: AnalyticsFilter) {
    try {
      const facts = await deps.store.listPaymentFacts(scope, {
        ...(filter.from ? { from: filter.from } : {}),
        ...(filter.to ? { to: filter.to } : {}),
        ...(filter.run_id ? { run_id: filter.run_id } : {}),
      });
      return applyFilter(facts, filter, ctxFor(scope));
    } catch (e) {
      if (e instanceof Error && /exceeds/.test(e.message))
        throw new ApiError(422, "result_too_large", e.message);
      throw e;
    }
  }

  async function summary(req: Request, ctx: Ctx, scope: Scope) {
    const filter = filterOf(parseQuery(FilterQuery, new URL(req.url)));
    const facts = await loadFacts(scope, filter);
    const [guards, actual, unresolved] = await Promise.all([
      deps.store.countGuardEvents(scope),
      deps.store.countActualDuplicates(scope),
      deps.store.listUnresolved(scope),
    ]);
    const open = unresolved.filter((u) => u.status === "open");
    const nowMs = deps.clock.now().getTime();
    return respond(
      200,
      {
        filter,
        sample: { payments: facts.length },
        summary: summarize(facts, ctxFor(scope), filter),
        duplicates_scope_wide: {
          note: "Guard counts are workspace-wide (not filtered).",
          prevented: guards,
          actual,
        },
        unresolved_scope_wide: {
          open: open.length,
          exhausted: unresolved.filter((u) => u.status === "exhausted").length,
          oldest_open_age_ms: open.length
            ? Math.max(...open.map((u) => nowMs - Date.parse(u.created_at)))
            : null,
        },
        margin_bps: deps.marginBpsFor(scope),
        generated_at: deps.clock.now().toISOString(),
      },
      ctx,
    );
  }

  async function breakdownRoute(req: Request, ctx: Ctx, scope: Scope) {
    const url = new URL(req.url);
    const by = url.searchParams.get("by");
    const filter = filterOf(parseQuery(FilterQuery, url, ["by"]));
    const facts = await loadFacts(scope, filter);
    const c = ctxFor(scope);
    let rows: unknown;
    if (by === "processor") rows = processorBreakdown(facts, c);
    else if (by === "decline_reason") rows = declineBreakdown(facts);
    else if (by === "heatmap") rows = approvalHeatmap(facts);
    else if (by === "latency_histogram") rows = latencyHistogram(facts);
    else if (by === "fees") rows = feeBreakdown(facts, c);
    else if (by === "traffic_hour" || by === "traffic_day")
      rows = trafficShare(facts, by === "traffic_hour" ? "hour" : "day");
    else if (by && (BREAKDOWN_DIMENSIONS as readonly string[]).includes(by))
      rows = breakdown(facts, by as Parameters<typeof breakdown>[1], c);
    else
      throw new ApiError(
        400,
        "validation_error",
        `by must be one of ${[...BREAKDOWN_DIMENSIONS, "processor", "decline_reason", "traffic_hour", "traffic_day", "heatmap", "latency_histogram", "fees"].join(", ")}`,
      );
    return respond(200, { by, filter, sample: { payments: facts.length }, rows }, ctx);
  }

  async function listPayments(req: Request, ctx: Ctx, scope: Scope) {
    const q = parseQuery(ListQuery, new URL(req.url));
    const { drill, limit, cursor, format, ...rest } = q;
    let facts = await loadFacts(scope, filterOf(rest));
    if (drill) facts = facts.filter(PREDICATES[drill]);
    facts.sort(
      (a, b) =>
        b.created_at.localeCompare(a.created_at) || b.payment_id.localeCompare(a.payment_id),
    );
    if (format === "csv") {
      const lines = [CSV_COLUMNS.join(",")];
      for (const f of facts) {
        const r = paymentListRow(f) as Record<string, unknown>;
        lines.push(CSV_COLUMNS.map((c) => csvCell(r[c])).join(","));
      }
      return new Response(lines.join("\r\n") + "\r\n", {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="railiq-payments-synthetic.csv"`,
          "cache-control": "no-store",
          "x-request-id": ctx.request_id,
        },
      });
    }
    const offset = cursor ? Number(cursor) : 0;
    const page = facts.slice(offset, offset + limit);
    return respond(
      200,
      {
        data: page.map(paymentListRow),
        total: facts.length,
        next_cursor: offset + limit < facts.length ? String(offset + limit) : null,
        drill: drill ?? null,
      },
      ctx,
    );
  }

  async function trace(_req: Request, ctx: Ctx, scope: Scope, id: string) {
    const p = await deps.store.getPayment(scope, id);
    if (!p) throw new ApiError(404, "payment_not_found", "No such payment in this merchant scope");
    const [cred, attempts, decisions, events, providerEvents, captures, operations, unresolved] =
      await Promise.all([
        deps.store.getCredential(scope, p.credential_id),
        deps.store.listAttempts(scope, id),
        deps.store.listRoutingDecisions(scope, id),
        deps.store.listPaymentEvents(scope, id),
        deps.store.listProviderEvents({ payment_id: id, limit: 100 }),
        deps.store.listCaptures(scope, id),
        deps.store.listOperationsForPayment(scope, id),
        deps.store.listUnresolved(scope),
      ]);
    const t0 = Date.parse(p.created_at);
    const at = (iso: string) => ({ at: iso, t_ms: Date.parse(iso) - t0 });
    const pendingNext =
      p.status === "unknown"
        ? "Verifying the original attempt with the provider (never failed over)"
        : p.status === "requires_action"
          ? "Waiting for customer authentication"
          : p.status === "authorized"
            ? "Capture or cancel"
            : null;
    return respond(
      200,
      {
        payment: { ...p, region: cred ? REGION_OF[cred.issuer_country] : null },
        credential: cred && {
          credential_id: cred.credential_id,
          issuer_id: cred.issuer_id,
          issuer_country: cred.issuer_country,
          card_network: cred.card_network,
          funding_type: cred.funding_type,
          token_type: cred.token_type,
          token_provider: cred.token_provider,
          status: cred.status,
          compatible_providers: cred.compatible_providers,
          supports_authentication: cred.supports_authentication,
        },
        attempts: attempts.map((a) => ({ ...a, ...at(a.created_at) })),
        routing_decisions: decisions.map((d) => ({ ...d, ...at(d.created_at) })),
        timeline: events.map((e) => ({ ...e, ...at(e.occurred_at) })),
        provider_events: providerEvents.map((e) => ({ ...e, ...at(e.received_at) })),
        captures: captures.map((c) => ({ ...c, ...at(c.created_at) })),
        operations: operations.map((o) => ({
          operation_id: o.operation_id,
          operation_type: o.operation_type,
          status: o.status,
          response_status: o.response_status,
          created_at: o.created_at,
          completed_at: o.completed_at,
        })),
        unresolved: unresolved.filter((u) => u.payment_id === id),
        recovered_by_retry: attempts.some(
          (a) => a.attempt_context === "retry" && a.status === "authorized",
        ),
        pending_next_action: pendingNext,
      },
      ctx,
    );
  }

  async function runs(_req: Request, ctx: Ctx, scope: Scope) {
    return respond(200, { data: await deps.store.listRuns(scope) }, ctx);
  }

  const definitions = (_req: Request, ctx: Ctx) => respond(200, { metrics: METRICS }, ctx);

  return { summary, breakdown: breakdownRoute, listPayments, trace, runs, definitions };
}
