import { PSP_LABEL } from "../_lib/format.ts";

interface Run {
  run_id: string;
  label: string;
  kind: string;
}

const SELECTS: Array<{ name: string; label: string; options: Array<[string, string]> }> = [
  {
    name: "processor",
    label: "Processor",
    options: Object.entries(PSP_LABEL).filter(([k]) => k !== "not_routed"),
  },
  {
    name: "region",
    label: "Issuer region",
    options: ["NA", "EU", "LATAM", "APAC", "AFRICA"].map((r) => [r, r]),
  },
  { name: "network", label: "Network", options: ["visa", "mastercard", "amex"].map((r) => [r, r]) },
  {
    name: "funding_type",
    label: "Funding",
    options: ["credit", "debit", "prepaid"].map((r) => [r, r]),
  },
  {
    name: "status",
    label: "Final status",
    options: ["authorized", "captured", "failed", "unknown", "requires_action", "cancelled"].map(
      (r) => [r, r],
    ),
  },
];

/** Plain GET form: works without JavaScript, every filter lands in the URL (shareable). */
export function FilterBar({
  action,
  values,
  runs,
  extra,
  compact,
}: {
  action: string;
  values: Record<string, string>;
  runs: Run[];
  extra?: Record<string, string>;
  /** Only run and period (screens where segment filters would not make sense). */
  compact?: boolean;
}) {
  return (
    <form className="filters card" action={action} method="get" aria-label="Filters">
      <label>
        Data run
        <select name="run_id" defaultValue={values.run_id ?? ""}>
          <option value="">All runs</option>
          {runs.map((r) => (
            <option key={r.run_id} value={r.run_id}>
              {r.kind === "live" ? "Live API traffic" : r.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        From (UTC)
        <input type="date" name="from" defaultValue={values.from ?? ""} />
      </label>
      <label>
        To (UTC, inclusive)
        <input type="date" name="to" defaultValue={values.to ?? ""} />
      </label>
      {(compact ? [] : SELECTS).map((s) => (
        <label key={s.name}>
          {s.label}
          <select name={s.name} defaultValue={values[s.name] ?? ""}>
            <option value="">All</option>
            {s.options.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      ))}
      {compact ? null : (
        <label>
          Country
          <input
            name="country"
            placeholder="e.g. GB"
            size={4}
            maxLength={2}
            defaultValue={values.country ?? ""}
            pattern="[A-Z]{2}"
          />
        </label>
      )}
      {Object.entries(extra ?? {}).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <button className="btn" type="submit">
        Apply
      </button>
      <a className="btn ghost" href={action}>
        Reset
      </a>
    </form>
  );
}
