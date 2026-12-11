import type { ExperimentArmRow } from "../store/types.ts";

/** One CSV row per arm × seed with the scalar metrics and processor shares (export API). */
export function armsCsv(experimentId: string, arms: ExperimentArmRow[]): string {
  const keys = [
    ...new Set(
      arms.flatMap((a) =>
        Object.entries(a.metrics)
          .filter(([, v]) => v === null || typeof v !== "object")
          .map(([k]) => k),
      ),
    ),
  ].sort();
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    // neutralise spreadsheet formulas and quote separators
    const safe = /^[=+\-@]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  const head = ["experiment_id", "arm_id", "seed", "label", "population_sha256", ...keys];
  const shares = ["psp_a", "psp_b", "psp_c"];
  const lines = [[...head, ...shares.map((p) => `share_${p}`)].join(",")];
  for (const a of arms) {
    const share = (a.metrics.traffic_share ?? {}) as Record<string, unknown>;
    lines.push(
      [
        experimentId,
        a.arm_id,
        a.seed,
        a.label,
        a.population_sha256,
        ...keys.map((k) => a.metrics[k]),
        ...shares.map((p) => share[p]),
      ]
        .map(cell)
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}
