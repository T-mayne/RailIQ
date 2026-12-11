import type { Comparison } from "./shared.ts";

/** Split a label into at most two lines of ~28 characters (SVG text does not wrap). */
function wrap(label: string, width = 28): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const word of label.split(" ")) {
    if (cur && (cur + " " + word).length > width) {
      lines.push(cur);
      cur = word;
    } else cur = cur ? `${cur} ${word}` : word;
  }
  if (cur) lines.push(cur);
  return lines.length > 2 ? [lines[0]!, `${lines[1]!.slice(0, width - 1)}…`] : lines;
}

/**
 * Paired difference per arm against the baseline: 95% interval (bar), mean (dot), per-seed values
 * (ticks) and the zero line. One seed → no interval, only the seed value. Pure SVG, no library.
 */
export function DiffChart({
  rows,
  labelOf,
  format,
  caption,
}: {
  rows: Comparison[];
  labelOf: (armId: string) => string;
  format: (x: number) => string;
  caption: string;
}) {
  if (!rows.length) return <div className="state">No comparison for this metric.</div>;
  const values = rows.flatMap((r) => [r.diff.mean, ...r.diff.per_seed, ...(r.diff.ci95 ?? []), 0]);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  const W = 640;
  const left = 200;
  const right = 110;
  const rowH = 40;
  const H = rows.length * rowH + 28;
  const x = (v: number) => left + ((v - lo) / (hi - lo)) * (W - left - right);
  return (
    <figure className="diff-chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${caption}. ${rows
          .map(
            (r) =>
              `${labelOf(r.arm_id)}: ${format(r.diff.mean)}${r.diff.ci95 ? `, 95% interval ${format(r.diff.ci95[0])} to ${format(r.diff.ci95[1])}` : ""}`,
          )
          .join("; ")}`}
      >
        <line
          x1={x(0)}
          x2={x(0)}
          y1={4}
          y2={H - 22}
          stroke="var(--slate-2)"
          strokeDasharray="3 3"
        />
        <text x={x(0)} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--slate)">
          0 (baseline)
        </text>
        {rows.map((r, i) => {
          const y = 18 + i * rowH;
          const shown = r.diff.excludes_zero === true;
          const color = shown ? (r.diff.mean >= 0 ? "var(--ok)" : "var(--err)") : "var(--slate)";
          return (
            <g key={r.arm_id}>
              <text
                x={left - 10}
                y={y - (wrap(labelOf(r.arm_id)).length - 1) * 6 + 4}
                textAnchor="end"
                fontSize="12"
                fill="var(--ink-2)"
              >
                {wrap(labelOf(r.arm_id)).map((line, k) => (
                  <tspan key={k} x={left - 10} dy={k === 0 ? 0 : 13}>
                    {line}
                  </tspan>
                ))}
              </text>
              {r.diff.ci95 ? (
                <line
                  x1={x(r.diff.ci95[0])}
                  x2={x(r.diff.ci95[1])}
                  y1={y}
                  y2={y}
                  stroke={color}
                  strokeWidth={6}
                  strokeLinecap="round"
                  opacity={0.35}
                />
              ) : null}
              {r.diff.per_seed.map((v, j) => (
                <line
                  key={j}
                  x1={x(v)}
                  x2={x(v)}
                  y1={y - 7}
                  y2={y + 7}
                  stroke="var(--ink-2)"
                  strokeWidth={1}
                />
              ))}
              <circle cx={x(r.diff.mean)} cy={y} r={5} fill={color} />
              <text x={W - right + 8} y={y + 4} fontSize="12" fill="var(--ink)">
                {format(r.diff.mean)}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption className="muted small">
        {caption} Dot: mean over seeds; bar: 95% interval; ticks: individual seeds. Coloured only
        when the interval excludes 0.
      </figcaption>
    </figure>
  );
}
