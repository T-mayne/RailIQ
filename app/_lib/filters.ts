/** URL filter params (dates as YYYY-MM-DD in the UI) <-> API query (ISO datetimes). */
export type SearchParams = Record<string, string | string[] | undefined>;

export const UI_FILTER_KEYS = [
  "run_id",
  "from",
  "to",
  "processor",
  "region",
  "country",
  "network",
  "funding_type",
  "currency",
  "status",
  "strategy",
  "failure_reason",
  "q",
] as const;

export function pick(sp: SearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of UI_FILTER_KEYS) {
    const v = sp[k];
    const s = Array.isArray(v) ? v[0] : v;
    if (s) out[k] = s;
  }
  return out;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Convert UI params to API params: `to` is inclusive in the UI, exclusive in the API. */
export function toApi(f: Record<string, string>): Record<string, string> {
  const out = { ...f };
  if (out.from && DAY.test(out.from)) out.from = `${out.from}T00:00:00.000Z`;
  if (out.to && DAY.test(out.to)) {
    const d = new Date(`${out.to}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    out.to = d.toISOString();
  }
  return out;
}

export function qs(params: Record<string, string | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) u.set(k, v);
  const s = u.toString();
  return s ? `?${s}` : "";
}
