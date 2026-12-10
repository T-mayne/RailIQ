/** Display formatting only. Values always arrive from the API as integer minor units / rates. */
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const usd2 = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const int = new Intl.NumberFormat("en-US");

const EXP: Record<string, number> = { JPY: 0, KRW: 0, CLP: 0, VND: 0, KWD: 3, BHD: 3 };

export const fmtUsdMinor = (minor: number | null | undefined, exact = false) =>
  minor === null || minor === undefined ? "—" : (exact ? usd2 : usd).format(minor / 100);
export const fmtCompactUsdMinor = (minor: number | null | undefined) =>
  minor === null || minor === undefined ? "—" : `$${compact.format(minor / 100)}`;
export function fmtMoney(
  minor: number | null | undefined,
  currency: string | null | undefined,
): string {
  if (minor === null || minor === undefined || !currency) return "—";
  const e = EXP[currency] ?? 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: e,
    maximumFractionDigits: e,
  }).format(minor / 10 ** e);
}
export const fmtInt = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : int.format(n);
export const fmtPct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined ? "—" : `${(v * 100).toFixed(digits)}%`;
export const fmtMs = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : `${int.format(Math.round(v))} ms`;
export const fmtTime = (iso: string) => iso.replace("T", " ").slice(0, 19) + "Z";

export interface Rate {
  numerator: number;
  denominator: number;
  value: number | null;
}
export const rateSub = (r: Rate) => `${int.format(r.numerator)} / ${int.format(r.denominator)}`;

export const STATUS_TONE: Record<string, string> = {
  authorized: "ok",
  captured: "ok",
  capture_pending: "info",
  cancelled: "",
  failed: "err",
  unknown: "warn",
  requires_action: "warn",
  routing: "info",
  authorizing: "info",
  cancel_pending: "info",
  refunded: "",
  partially_refunded: "",
};
export const PSP_LABEL: Record<string, string> = {
  psp_a: "PSP A (sim)",
  psp_b: "PSP B (sim)",
  psp_c: "PSP C (sim)",
  not_routed: "Not routed",
};
export const PSP_COLOR: Record<string, string> = {
  psp_a: "var(--psp-a)",
  psp_b: "var(--psp-b)",
  psp_c: "var(--psp-c)",
  not_routed: "var(--none)",
};
