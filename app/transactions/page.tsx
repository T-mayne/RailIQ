import Link from "next/link";
import { FilterBar } from "../_components/FilterBar.tsx";
import { ErrorState } from "../_components/Kpi.tsx";
import { Shell } from "../_components/Shell.tsx";
import { pick, qs, toApi, type SearchParams } from "../_lib/filters.ts";
import { fmtInt, fmtMoney, fmtTime, PSP_LABEL, STATUS_TONE } from "../_lib/format.ts";
import { apiGet, getMe, UiApiError } from "../../server/ui-api.ts";

export const dynamic = "force-dynamic";

interface ListRow {
  id: string;
  order_id: string;
  amount_minor: number;
  currency: string;
  status: string;
  failure_reason: string | null;
  issuer_country: string;
  card_network: string;
  first_processor: string | null;
  final_processor: string | null;
  attempts: number;
  recovered_by_retry: boolean;
  estimated_fee_minor: number;
  fee_currency: string | null;
  created_at: string;
}

const DRILL_LABEL: Record<string, string> = {
  routed: "routed (≥ 1 attempt)",
  not_routed: "not routed",
  authorized: "authorized",
  first_attempt_authorized: "authorized on the first attempt",
  captured: "captured",
  retried: "retried",
  recovered: "recovered by retry",
  pending: "pending",
  duplicate: "duplicate authorizations",
  ever_unknown: "entered unknown",
  eligible: "eligible",
};

export default async function Transactions({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const me = await getMe();
  const sp = await searchParams;
  const ui = pick(sp);
  const drill = typeof sp.drill === "string" ? sp.drill : undefined;
  const cursor = typeof sp.cursor === "string" ? sp.cursor : undefined;
  const api = toApi(ui);
  try {
    const [runs, list] = await Promise.all([
      apiGet<{ data: Array<{ run_id: string; label: string; kind: string }> }>("/runs"),
      apiGet<{ data: ListRow[]; total: number; next_cursor: string | null }>("/payments", {
        ...api,
        drill,
        cursor,
        limit: "50",
      }),
    ]);
    const offset = cursor ? Number(cursor) : 0;
    return (
      <Shell
        me={me}
        active="transactions"
        title="Transactions"
        context={
          <a
            className="btn secondary"
            href={`/api/v1/payments${qs({ ...api, drill, format: "csv" })}`}
          >
            Export CSV (synthetic)
          </a>
        }
      >
        <FilterBar
          action="/transactions"
          values={ui}
          runs={runs.data}
          extra={drill ? { drill } : {}}
        />
        <section className="card">
          <h2>
            {fmtInt(list.total)} payments
            {drill ? (
              <>
                {" "}
                <span className="badge info">{DRILL_LABEL[drill] ?? drill}</span>{" "}
                <Link className="small" href={`/transactions${qs(ui)}`}>
                  clear
                </Link>
              </>
            ) : null}
          </h2>
          {list.data.length === 0 ? (
            <div className="state">No payments match these filters.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <caption className="sr-only">Payments, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">Payment</th>
                    <th scope="col">Order</th>
                    <th scope="col" className="num">
                      Amount
                    </th>
                    <th scope="col">Issuer</th>
                    <th scope="col">Route</th>
                    <th scope="col" className="num">
                      Attempts
                    </th>
                    <th scope="col">Final status</th>
                    <th scope="col" className="num">
                      Est. fees
                    </th>
                    <th scope="col">Created (UTC)</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <Link className="mono" href={`/transactions/${r.id}`}>
                          {r.id}
                        </Link>
                      </td>
                      <td className="mono">{r.order_id}</td>
                      <td className="num">{fmtMoney(r.amount_minor, r.currency)}</td>
                      <td>
                        {r.issuer_country} · {r.card_network}
                      </td>
                      <td>
                        {r.first_processor ? (
                          PSP_LABEL[r.first_processor]
                        ) : (
                          <span className="muted">—</span>
                        )}
                        {r.final_processor && r.final_processor !== r.first_processor ? (
                          <> → {PSP_LABEL[r.final_processor]}</>
                        ) : null}
                        {r.recovered_by_retry ? (
                          <span className="badge ok" style={{ marginLeft: 6 }}>
                            recovered
                          </span>
                        ) : null}
                      </td>
                      <td className="num">{r.attempts}</td>
                      <td>
                        <span className={`badge ${STATUS_TONE[r.status] ?? ""}`}>{r.status}</span>
                        {r.failure_reason ? (
                          <span className="muted small"> {r.failure_reason}</span>
                        ) : null}
                      </td>
                      <td className="num">{fmtMoney(r.estimated_fee_minor, r.fee_currency)}</td>
                      <td className="mono">{fmtTime(r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <nav
            aria-label="Pagination"
            style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}
          >
            {offset > 0 ? (
              <Link
                className="btn ghost"
                href={`/transactions${qs({ ...ui, drill, cursor: String(Math.max(0, offset - 50)) })}`}
              >
                Previous
              </Link>
            ) : null}
            <span className="muted small">
              {list.total
                ? `${fmtInt(offset + 1)}–${fmtInt(offset + list.data.length)} of ${fmtInt(list.total)}`
                : ""}
            </span>
            {list.next_cursor ? (
              <Link
                className="btn ghost"
                href={`/transactions${qs({ ...ui, drill, cursor: list.next_cursor })}`}
              >
                Next
              </Link>
            ) : null}
          </nav>
        </section>
      </Shell>
    );
  } catch (e) {
    if (!(e instanceof UiApiError)) throw e;
    return (
      <Shell me={me} active="transactions" title="Transactions">
        <ErrorState>{`${e.code}: ${e.message}`}</ErrorState>
      </Shell>
    );
  }
}
