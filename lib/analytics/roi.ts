/**
 * Editable ROI model (spec §17). MODELED, not observed: every input is an assumption.
 * Avoids double counting: the margin is already net of payment fees, so fee savings are
 * computed only on the BASELINE approved volume, never again on the recovered volume.
 * Amounts are integer minor units (cents); rates are basis points; rounding HALF_UP.
 */
export interface RoiInputs {
  monthly_attempted_minor: number;
  baseline_auth_bps: number;
  uplift_bps: number;
  incremental_margin_bps: number;
  fee_reduction_bps: number;
}

export interface RoiResult {
  baseline_approved_minor: number;
  recovered_minor: number;
  margin_on_recovered_minor: number;
  fee_savings_minor: number;
  monthly_contribution_minor: number;
  annual_contribution_minor: number;
  caveats: string[];
}

export const SPEC_ROI_EXAMPLE: RoiInputs = {
  monthly_attempted_minor: 100_000_000_00,
  baseline_auth_bps: 9_200,
  uplift_bps: 150,
  incremental_margin_bps: 3_000,
  fee_reduction_bps: 10,
};

const bps = (minor: number, b: number) => {
  const n = BigInt(minor) * BigInt(b);
  return Number((n + 5_000n) / 10_000n); // HALF_UP for non-negative values
};

export function computeRoi(i: RoiInputs): RoiResult {
  for (const [k, v] of Object.entries(i))
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${k} must be a non-negative integer`);
  if (i.baseline_auth_bps + i.uplift_bps > 10_000)
    throw new Error("baseline + uplift cannot exceed 100%");
  const baseline = bps(i.monthly_attempted_minor, i.baseline_auth_bps);
  const recovered = bps(i.monthly_attempted_minor, i.uplift_bps);
  const margin = bps(recovered, i.incremental_margin_bps);
  const savings = bps(baseline, i.fee_reduction_bps);
  const monthly = margin + savings;
  return {
    baseline_approved_minor: baseline,
    recovered_minor: recovered,
    margin_on_recovered_minor: margin,
    fee_savings_minor: savings,
    monthly_contribution_minor: monthly,
    annual_contribution_minor: monthly * 12,
    caveats: [
      "Modeled from your assumptions, not measured.",
      "Assumes equal ticket sizes and that recovered authorizations are captured.",
      "Authorization does not guarantee capture or incremental revenue.",
      "Before implementation costs and modeled losses.",
    ],
  };
}
