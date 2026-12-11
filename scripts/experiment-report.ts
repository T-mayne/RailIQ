/**
 * Render an experiment result as Markdown (facts only: setup, per-arm metrics, paired
 * differences, caveats, manifest, reproduce command). Interpretation is written by a person
 * from these numbers, never generated here.
 */
import type { ArmMetrics, ExperimentResult } from "../simulator/lab/runner.ts";

const usd = (minor: number) =>
  `${minor < 0 ? "−" : ""}$${(Math.abs(minor) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
const pct = (x: number | null, d = 2) => (x === null ? "—" : `${(x * 100).toFixed(d)}%`);
const pp = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(2)} pp`;
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const range = (xs: number[], f: (x: number) => string) =>
  xs.length > 1 ? ` (${f(Math.min(...xs))} – ${f(Math.max(...xs))})` : "";

type Fmt = { label: string; get: (m: ArmMetrics) => number | null; fmt: (x: number) => string };
const ROWS: Fmt[] = [
  { label: "Requests authorized (any payment)", get: (m) => m.request_auth_rate, fmt: pct },
  { label: "First-attempt authorization", get: (m) => m.first_attempt_auth_rate, fmt: pct },
  { label: "Eventual authorization (eligible)", get: (m) => m.eventual_auth_rate, fmt: pct },
  {
    label: "Contribution per 1,000 requests",
    get: (m) => m.contribution_per_1000_requests,
    fmt: usd,
  },
  { label: "Captured volume", get: (m) => m.captured_volume, fmt: usd },
  { label: "Estimated fees (all attempts)", get: (m) => m.estimated_fees, fmt: usd },
  { label: "Effective fee rate (fees ÷ captured)", get: (m) => m.effective_fee_rate, fmt: pct },
  {
    label: "Unknown outcomes (of routed)",
    get: (m) => m.unknown_outcome_rate,
    fmt: (x) => pct(x, 3),
  },
  {
    label: "Technical error rate (attempts)",
    get: (m) => m.technical_error_rate,
    fmt: (x) => pct(x, 3),
  },
  {
    label: "Processor latency P50",
    get: (m) => m.latency_p50_ms,
    fmt: (x) => `${x.toFixed(0)} ms`,
  },
  {
    label: "Processor latency P95",
    get: (m) => m.latency_p95_ms,
    fmt: (x) => `${x.toFixed(0)} ms`,
  },
  { label: "Attempts per request", get: (m) => m.attempts / m.requests, fmt: (x) => x.toFixed(3) },
  {
    label: "Resubmitted payments (naive only)",
    get: (m) => m.resubmissions,
    fmt: (x) => x.toFixed(0),
  },
  {
    label: "True duplicate authorizations (evaluator)",
    get: (m) => m.true_duplicate_requests,
    fmt: (x) => x.toFixed(1),
  },
  { label: "Share of attempts: PSP A", get: (m) => m.traffic_share.psp_a, fmt: (x) => pct(x, 1) },
  { label: "Share of attempts: PSP B", get: (m) => m.traffic_share.psp_b, fmt: (x) => pct(x, 1) },
  { label: "Share of attempts: PSP C", get: (m) => m.traffic_share.psp_c, fmt: (x) => pct(x, 1) },
];

const DIFF_FMT: Record<string, (x: number) => string> = {
  first_attempt_auth_rate: pp,
  eventual_auth_rate: pp,
  request_auth_rate: pp,
  effective_fee_rate: pp,
  unknown_outcome_rate: pp,
  captured_volume: (x) => (x >= 0 ? "+" : "") + usd(x),
  estimated_fees: (x) => (x >= 0 ? "+" : "") + usd(x),
  contribution_per_1000_requests: (x) => (x >= 0 ? "+" : "") + usd(x),
  latency_p50_ms: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(0)} ms`,
  true_duplicate_requests: (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`,
};

export function renderReport(r: ExperimentResult, command: string): string {
  const d = r.definition;
  const arms = r.arms;
  const L: string[] = [];
  L.push(`# ${d.title}`, "");
  L.push(
    "> **Synthetic experiment.** Simulated processors, synthetic customers and invented",
    "> magnitudes. These numbers describe RailIQ's behaviour in its own simulated world; they are",
    "> not evidence about real processors or real merchants.",
    "",
  );
  L.push(`**Question.** ${d.question}`, "");
  L.push(`- Experiment id: \`${r.experiment_id}\``);
  L.push(`- Definition SHA-256: \`${r.definition_sha256}\``);
  L.push(
    `- Scenario: \`${d.scenario_id}\` (${String(r.manifest.scenario)}); pricing: ${String(r.manifest.pricing_book)}`,
  );
  L.push(
    `- Population: ${d.population.size.toLocaleString("en-US")} requests per seed, from ${d.population.start} over ${d.population.days} day(s); seeds ${d.seeds.join(", ")}`,
  );
  L.push(`- Baseline arm: \`${d.baseline_arm}\`; margin ${(d.margin_bps / 100).toFixed(0)}%`);
  L.push(
    `- Software: \`${(r.manifest.software as { commit: string }).commit}\`${(r.manifest.software as { dirty: boolean }).dirty ? " (uncommitted changes)" : ""}; model \`${String(r.manifest.model)}\``,
    "",
  );

  L.push("## Arms", "", "| Arm | Strategy | Retry | Breaker | Estimator | Pricing | Notes |");
  L.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const a of d.arms)
    L.push(
      `| \`${a.arm_id}\` ${a.label} | ${a.strategy} | ${a.retry_budget} | ${a.breaker ? "on" : "off"} | ${a.estimator} | ${a.pricing_book ?? d.pricing_book} | ${a.naive_resubmit ? "naive resubmission (simulated only)" : ""} |`,
    );
  L.push("");

  L.push(
    "## Results (mean over seeds; range across seeds in brackets)",
    "",
    `| Metric | ${arms.map((a) => `\`${a.arm_id}\``).join(" | ")} |`,
    `| --- | ${arms.map(() => "---").join(" | ")} |`,
  );
  for (const row of ROWS) {
    const cells = arms.map((a) => {
      const xs = a.per_seed.map((s) => row.get(s.metrics)).filter((x): x is number => x !== null);
      return xs.length ? `${row.fmt(mean(xs))}${range(xs, row.fmt)}` : "—";
    });
    L.push(`| ${row.label} | ${cells.join(" | ")} |`);
  }
  L.push("");

  L.push(
    `## Paired differences against \`${d.baseline_arm}\``,
    "",
    "Per seed: arm − baseline on the same population and hidden outcomes. Mean with a two-sided 95% Student-t interval over seeds.",
    "",
    "| Arm | Metric | Mean difference | 95% interval | Per seed | Interval excludes 0 |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const c of r.comparisons) {
    const f = DIFF_FMT[c.metric] ?? ((x: number) => x.toFixed(4));
    L.push(
      `| \`${c.arm_id}\` | ${c.metric} | ${f(c.diff.mean)} | ${c.diff.ci95 ? `${f(c.diff.ci95[0])} to ${f(c.diff.ci95[1])}` : "— (one seed)"} | ${c.diff.per_seed.map(f).join(", ")} | ${c.diff.excludes_zero === null ? "—" : c.diff.excludes_zero ? "yes" : "no"} |`,
    );
  }
  L.push("");

  if (d.focus) {
    L.push(
      `## Focus: ${d.focus.label}`,
      "",
      "| Arm | Payments | First-attempt auth | Eventual auth | Contribution per 1,000 payments | PSP A / B / C share |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const a of arms) {
      const fs = a.per_seed.map((s) => s.metrics.focus!).filter(Boolean);
      const m = (g: (x: (typeof fs)[number]) => number | null) => {
        const xs = fs.map(g).filter((x): x is number => x !== null);
        return xs.length ? mean(xs) : null;
      };
      const share = (p: "psp_a" | "psp_b" | "psp_c") =>
        pct(
          m((x) => x.traffic_share[p]),
          1,
        );
      const contrib = m((x) => x.contribution_per_1000_payments);
      L.push(
        `| \`${a.arm_id}\` | ${m((x) => x.payments)?.toFixed(0) ?? "—"} | ${pct(m((x) => x.first_attempt_auth_rate))} | ${pct(m((x) => x.eventual_auth_rate))} | ${contrib === null ? "—" : usd(contrib)} | ${share("psp_a")} / ${share("psp_b")} / ${share("psp_c")} |`,
      );
    }
    L.push("");
  }

  L.push("## Caveats", "");
  for (const c of d.caveats) L.push(`- ${c}`);
  for (const [k, v] of Object.entries(r.manifest.method as Record<string, string>))
    L.push(`- **${k.replaceAll("_", " ")}:** ${v}`);
  L.push("", "## Reproduce", "", "```bash", command, "```", "");
  L.push(
    "Same definition, seeds, software commit and model reproduce identical metrics (`npm run experiment -- verify <key>` re-runs and compares).",
    "",
    "## Manifest",
    "",
    "```json",
    JSON.stringify(r.manifest, null, 2),
    "```",
    "",
    "## Wall time per arm and seed",
    "",
    `| Arm | ${d.seeds.map((s) => `seed ${s}`).join(" | ")} |`,
    `| --- | ${d.seeds.map(() => "---").join(" | ")} |`,
  );
  for (const a of arms)
    L.push(
      `| \`${a.arm_id}\` | ${a.per_seed.map((s) => `${(s.wall_ms / 1000).toFixed(1)} s`).join(" | ")} |`,
    );
  L.push("");
  return L.join("\n");
}

/** One CSV row per arm × seed with the scalar metrics. */
export function renderCsv(r: ExperimentResult): string {
  const keys = Object.keys(r.arms[0]!.per_seed[0]!.metrics).filter(
    (k) => k !== "traffic_share" && k !== "focus",
  ) as Array<keyof ArmMetrics>;
  const head = [
    "experiment_id",
    "arm_id",
    "seed",
    "population_sha256",
    ...keys,
    "share_psp_a",
    "share_psp_b",
    "share_psp_c",
  ];
  const lines = [head.join(",")];
  for (const a of r.arms)
    for (const s of a.per_seed)
      lines.push(
        [
          r.experiment_id,
          a.arm_id,
          s.seed,
          s.population_sha256,
          ...keys.map((k) => String(s.metrics[k] ?? "")),
          s.metrics.traffic_share.psp_a,
          s.metrics.traffic_share.psp_b,
          s.metrics.traffic_share.psp_c,
        ].join(","),
      );
  return lines.join("\n") + "\n";
}
