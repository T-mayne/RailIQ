import { describe, expect, it } from "vitest";
import { SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../../lib/eligibility/registry.ts";
import { retryAction, retryDecision } from "../../lib/payments/retry.ts";
import { policyRestrictions, validatePolicy } from "../../lib/policies/policy.ts";
import type { NormalizedReason } from "../../lib/processors/contract.ts";

const ok = {
  strategy: "expected_contribution",
  margin_bps: 3000,
  allowed_processors: ["psp_a", "psp_b", "psp_c"],
  retry_budget: 1,
};

describe("policy validation", () => {
  it("accepts a valid policy and fills defaults", () => {
    const r = validatePolicy(ok, CAPABILITY_REGISTRY_V1);
    expect(r.problems).toEqual([]);
    expect(r.policy).toMatchObject({ processor_rules: [], notes: null });
  });
  it("rejects attempts to disable mandatory rules, unknown PSPs, empty lists, budgets > 1", () => {
    expect(
      validatePolicy(
        { ...ok, disable_mandatory_rules: true },
        CAPABILITY_REGISTRY_V1,
      ).problems.join(),
    ).toMatch(/Unrecognized key/);
    expect(
      validatePolicy({ ...ok, allowed_processors: ["psp_z"] }, CAPABILITY_REGISTRY_V1).policy,
    ).toBeNull();
    expect(
      validatePolicy({ ...ok, allowed_processors: [] }, CAPABILITY_REGISTRY_V1).policy,
    ).toBeNull();
    expect(validatePolicy({ ...ok, retry_budget: 2 }, CAPABILITY_REGISTRY_V1).policy).toBeNull();
    expect(
      validatePolicy({ ...ok, allowed_processors: ["psp_a", "psp_a"] }, CAPABILITY_REGISTRY_V1)
        .problems,
    ).toContain("allowed_processors: duplicates");
    expect(
      validatePolicy({ ...ok, strategy: "static_primary" }, CAPABILITY_REGISTRY_V1).problems.join(),
    ).toMatch(/retry_budget must be 0/);
    expect(
      validatePolicy(
        { ...ok, processor_rules: [{ processor_id: "psp_c" }] },
        CAPABILITY_REGISTRY_V1,
      ).problems.join(),
    ).toMatch(/restricts nothing/);
    expect(
      validatePolicy(
        {
          ...ok,
          allowed_processors: ["psp_a"],
          processor_rules: [{ processor_id: "psp_c", deny_networks: ["visa"] }],
        },
        CAPABILITY_REGISTRY_V1,
      ).problems.join(),
    ).toMatch(/not an allowed processor/);
  });
  it("restrictions narrow by country, network and USD-equivalent amount", () => {
    const rules = [
      { processor_id: "psp_a" as const, deny_issuer_countries: ["GB" as const] },
      { processor_id: "psp_b" as const, deny_networks: ["amex" as const] },
      { processor_id: "psp_c" as const, max_amount_usd_minor: 50_000 },
    ];
    const r = policyRestrictions(
      { processor_rules: rules },
      { issuer_country: "GB", card_network: "amex" },
      { amount_minor: 50_000, currency: "GBP" },
      SYNTHETIC_FX_V1,
    );
    expect(Object.fromEntries(r)).toEqual({
      psp_a: "policy_denies_issuer_country",
      psp_b: "policy_denies_network",
      psp_c: "policy_amount_limit",
    });
    expect(
      policyRestrictions(
        { processor_rules: rules },
        { issuer_country: "US", card_network: "visa" },
        { amount_minor: 100, currency: "USD" },
        SYNTHETIC_FX_V1,
      ).size,
    ).toBe(0);
  });
});

describe("retry decision table (V1: at most one extra attempt)", () => {
  it("maps every normalized reason per ROUTING_ENGINE §7", () => {
    const expected: Record<NormalizedReason, string> = {
      approved: "stop",
      processor_unavailable: "retry_alternative",
      confirmed_technical_failure: "retry_alternative",
      route_not_supported: "retry_alternative",
      insufficient_funds: "customer_action",
      invalid_credentials: "customer_action",
      expired_card: "customer_action",
      authentication_required: "customer_action",
      suspected_fraud: "stop",
      issuer_retry_prohibited: "stop",
      authentication_failed: "stop",
      unclassified_decline: "stop",
      unknown_outcome: "verify_original",
    };
    for (const [r, a] of Object.entries(expected))
      expect(retryAction(r as NormalizedReason), r).toBe(a);
  });
  it("allows a retry only after a definitive permitted failure within budget", () => {
    const d = (o: Partial<Parameters<typeof retryDecision>[0]>) =>
      retryDecision({
        attempt_status: "confirmed_failure",
        normalized_reason: "confirmed_technical_failure",
        attempts_made: 1,
        retry_budget: 1,
        ...o,
      });
    expect(d({})).toMatchObject({ allowed: true, action: "retry_alternative" });
    expect(d({ retry_budget: 0 })).toMatchObject({ allowed: false, why: "retry_budget_exhausted" });
    expect(d({ attempts_made: 2 })).toMatchObject({
      allowed: false,
      why: "retry_budget_exhausted",
    });
    expect(d({ normalized_reason: "insufficient_funds" })).toMatchObject({
      allowed: false,
      action: "customer_action",
    });
    expect(d({ normalized_reason: "suspected_fraud" })).toMatchObject({
      allowed: false,
      action: "stop",
    });
    expect(d({ attempt_status: "unknown", normalized_reason: "unknown_outcome" })).toMatchObject({
      allowed: false,
      action: "verify_original",
    });
    expect(d({ attempt_status: "intent_recorded", normalized_reason: null })).toMatchObject({
      allowed: false,
      action: "verify_original",
    });
    expect(d({ attempt_status: "rejected_not_executed", normalized_reason: null })).toMatchObject({
      allowed: true,
      alert: "route_not_supported_after_eligibility",
    });
    expect(d({ attempt_status: "authorized", normalized_reason: "approved" })).toMatchObject({
      allowed: false,
      action: "stop",
    });
  });
});
