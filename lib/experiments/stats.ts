/**
 * Paired comparison across seeds (M8 decision E).
 *
 * Every arm runs on the same population and the same hidden outcomes for a given seed, so the
 * per-seed difference d_s = arm_s − baseline_s removes most population noise. Across seeds we
 * report the mean difference and a two-sided 95% Student-t interval:
 *   mean(d) ± t(0.975, n−1) · sd(d) / √n
 * With one seed there is no interval (null), never a made-up one. The per-seed values are
 * always returned so a reader can see the spread directly.
 *
 * Limitation (stated in every report): the interval reflects variation across seeds of the
 * synthetic world only, not uncertainty about whether the world resembles reality.
 */

/** t(0.975, df) for df = 1..30; df > 30 uses the normal 1.96 (conservative enough for a prototype). */
const T975 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048,
  2.045, 2.042,
];
export const tCritical975 = (df: number): number => (df >= 1 && df <= 30 ? T975[df - 1]! : 1.96);

export interface PairedDifference {
  /** arm − baseline, one value per seed (same order as the seeds). */
  per_seed: number[];
  n: number;
  mean: number;
  sd: number | null;
  ci95: [number, number] | null;
  /** True when the interval excludes 0 (only possible with n ≥ 2). */
  excludes_zero: boolean | null;
}

export function pairedDifference(arm: number[], baseline: number[]): PairedDifference {
  if (arm.length !== baseline.length || arm.length === 0)
    throw new Error("pairedDifference needs equal, non-empty per-seed arrays");
  const d = arm.map((v, i) => v - baseline[i]!);
  const n = d.length;
  const mean = d.reduce((s, x) => s + x, 0) / n;
  if (n < 2) return { per_seed: d, n, mean, sd: null, ci95: null, excludes_zero: null };
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));
  const half = (tCritical975(n - 1) * sd) / Math.sqrt(n);
  const ci95: [number, number] = [mean - half, mean + half];
  return { per_seed: d, n, mean, sd, ci95, excludes_zero: ci95[0] > 0 || ci95[1] < 0 };
}

export function meanOf(xs: number[]): number {
  return xs.reduce((s, x) => s + x, 0) / xs.length;
}
