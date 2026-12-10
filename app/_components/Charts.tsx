import { PSP_COLOR, PSP_LABEL } from "../_lib/format.ts";

/**
 * Small accessible SVG charts (no chart library, decision C). Each chart has a title and a
 * description for screen readers and a data-table fallback.
 */
interface Point {
  key: string;
  value: number | null;
  n?: number;
}

const W = 640;
const H = 200;
const PAD = { l: 44, r: 12, t: 10, b: 26 };

function ticks(max: number, count = 4) {
  return Array.from({ length: count + 1 }, (_, i) => (max * i) / count);
}

export function LineChart({
  id,
  title,
  points,
  format,
  yMax,
  yMin = 0,
}: {
  id: string;
  title: string;
  points: Point[];
  format: (v: number) => string;
  yMax?: number;
  yMin?: number;
}) {
  const vals = points.map((p) => p.value).filter((v): v is number => v !== null);
  if (!vals.length) return <div className="state">No data in this period.</div>;
  const max = yMax ?? Math.max(...vals) * 1.1;
  const min = yMin;
  const x = (i: number) =>
    PAD.l + (points.length < 2 ? 0 : (i * (W - PAD.l - PAD.r)) / (points.length - 1));
  const y = (v: number) => H - PAD.b - ((v - min) / (max - min || 1)) * (H - PAD.t - PAD.b);
  let d = "";
  points.forEach((p, i) => {
    if (p.value === null) return;
    d += `${d && points[i - 1]?.value !== null ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`;
  });
  const every = Math.max(1, Math.ceil(points.length / 8));
  return (
    <figure style={{ margin: 0 }}>
      <svg
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby={`${id}-t ${id}-d`}
      >
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>
          {points.length} points from {points[0]?.key} to {points.at(-1)?.key}; range{" "}
          {format(Math.min(...vals))} to {format(Math.max(...vals))}.
        </desc>
        {ticks(max - min).map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(min + t)} y2={y(min + t)} stroke="#e2e8f0" />
            <text x={PAD.l - 6} y={y(min + t) + 3} textAnchor="end">
              {format(min + t)}
            </text>
          </g>
        ))}
        <path d={d} fill="none" stroke="var(--teal)" strokeWidth="2" />
        {points.map((p, i) =>
          i % every === 0 ? (
            <text key={p.key} x={x(i)} y={H - 8} textAnchor="middle">
              {p.key}
            </text>
          ) : null,
        )}
      </svg>
      <DataTable
        rows={points.map((p) => [p.key, p.value === null ? "—" : format(p.value), p.n ?? ""])}
        head={["Bucket", "Value", "n"]}
      />
    </figure>
  );
}

export function ShareChart({
  id,
  title,
  rows,
  keys,
}: {
  id: string;
  title: string;
  rows: Array<Record<string, number | string>>;
  keys: string[];
}) {
  if (!rows.length) return <div className="state">No data in this period.</div>;
  const bw = (W - PAD.l - PAD.r) / rows.length;
  const y = (f: number) => PAD.t + f * (H - PAD.t - PAD.b);
  const every = Math.max(1, Math.ceil(rows.length / 8));
  return (
    <figure style={{ margin: 0 }}>
      <svg
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby={`${id}-t ${id}-d`}
      >
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>
          Stacked share of first attempts per bucket for{" "}
          {keys.map((k) => PSP_LABEL[k] ?? k).join(", ")}.
        </desc>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <text key={t} x={PAD.l - 6} y={y(1 - t) + 3} textAnchor="end">
            {Math.round(t * 100)}%
          </text>
        ))}
        {rows.map((r, i) => {
          const total = Number(r.total) || 1;
          let acc = 0;
          return (
            <g key={String(r.key)}>
              {keys.map((k) => {
                const f = (Number(r[k]) || 0) / total;
                const rect = (
                  <rect
                    key={k}
                    x={PAD.l + i * bw + 0.5}
                    width={Math.max(bw - 1, 0.5)}
                    y={y(acc)}
                    height={y(acc + f) - y(acc)}
                    fill={PSP_COLOR[k] ?? "#94a3b8"}
                  />
                );
                acc += f;
                return rect;
              })}
              {i % every === 0 ? (
                <text x={PAD.l + i * bw + bw / 2} y={H - 8} textAnchor="middle">
                  {String(r.key).slice(11, 16) || String(r.key).slice(5, 10)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <div className="legend">
        {keys.map((k) => (
          <span key={k}>
            <i className="dot" style={{ background: PSP_COLOR[k] }} /> {PSP_LABEL[k] ?? k}
          </span>
        ))}
      </div>
      <DataTable
        head={["Bucket", "Payments", ...keys.map((k) => PSP_LABEL[k] ?? k)]}
        rows={rows.map((r) => [
          String(r.key),
          String(r.total),
          ...keys.map((k) => String(r[k] ?? 0)),
        ])}
      />
    </figure>
  );
}

/** Horizontal bars with optional 95% interval whiskers. */
export function BarList({
  rows,
  format,
  max = 1,
}: {
  rows: Array<{
    key: string;
    value: number | null;
    low?: number | null;
    high?: number | null;
    n: number;
    href?: string;
  }>;
  format: (v: number) => string;
  max?: number;
}) {
  if (!rows.length) return <div className="state">No data in this period.</div>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Segment</th>
            <th scope="col" style={{ width: "45%" }}>
              Value (95% interval)
            </th>
            <th scope="col" className="num">
              Value
            </th>
            <th scope="col" className="num">
              Sample
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.href ? <a href={r.href}>{r.key}</a> : r.key}</td>
              <td>
                <svg
                  viewBox="0 0 100 10"
                  width="100%"
                  height="12"
                  aria-hidden="true"
                  preserveAspectRatio="none"
                >
                  <rect x="0" y="2" width="100" height="6" fill="#f1f5f9" />
                  {r.value !== null ? (
                    <rect x="0" y="2" width={(r.value / max) * 100} height="6" fill="var(--teal)" />
                  ) : null}
                  {r.low != null && r.high != null ? (
                    <line
                      x1={(r.low / max) * 100}
                      x2={(r.high / max) * 100}
                      y1="5"
                      y2="5"
                      stroke="var(--navy)"
                      strokeWidth="1.2"
                    />
                  ) : null}
                </svg>
              </td>
              <td className="num">{r.value === null ? "—" : format(r.value)}</td>
              <td className="num">{r.n.toLocaleString("en-US")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DataTable({ head, rows }: { head: string[]; rows: Array<Array<string | number>> }) {
  return (
    <details className="data">
      <summary>Show data table</summary>
      <div className="table-wrap" style={{ maxHeight: 260 }}>
        <table>
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
