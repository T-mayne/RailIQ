import { describe, expect, it } from "vitest";
import { SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import {
  evaluateEligibility,
  preRouteMetadata,
  type EligibilityInput,
} from "../../lib/eligibility/engine.ts";
import {
  CAPABILITY_REGISTRY_V1,
  validateRegistry,
  type CapabilityRegistry,
} from "../../lib/eligibility/registry.ts";
import type { CredentialRow } from "../../lib/store/types.ts";

const cred: CredentialRow = {
  credential_id: "cred_1",
  customer_id: "cus_1",
  issuer_id: "iss_gb_a",
  issuer_country: "GB",
  card_network: "mastercard",
  funding_type: "credit",
  token_type: "network_token",
  token_provider: null,
  status: "active",
  compatible_providers: ["psp_a", "psp_b", "psp_c"],
  supports_authentication: true,
};
const input = (
  o: Partial<EligibilityInput> = {},
  c: Partial<CredentialRow> = {},
): EligibilityInput => ({
  merchant_id: "merchant_nova",
  amount_minor: 10_000,
  currency: "GBP",
  channel: "ecommerce",
  capture_method: "manual",
  credential: { ...cred, ...c },
  allowed: ["psp_a", "psp_b", "psp_c"],
  ...o,
});
const run = (
  i: EligibilityInput,
  registry: CapabilityRegistry = CAPABILITY_REGISTRY_V1,
  healthAllows?: (p: string) => boolean,
) => evaluateEligibility(i, { registry, fx: SYNTHETIC_FX_V1, healthAllows });
const reasons = (r: ReturnType<typeof run>) =>
  Object.fromEntries(r.excluded.map((e) => [e.processor_id, e.reason]));

describe("eligibility engine", () => {
  it("UK Mastercard GBP £100: all three eligible, in preference order", () => {
    const r = run(input());
    expect(r.eligible.map((e) => e.processor_id)).toEqual(["psp_a", "psp_b", "psp_c"]);
    expect(r.excluded).toEqual([]);
    expect(r.registry_version).toBe("novacommerce.capabilities.v1");
  });

  it("separates global support from merchant enablement (BRL on C) and covers INR/GHS", () => {
    expect(reasons(run(input({ currency: "BRL" })))).toEqual({ psp_c: "currency_not_enabled" });
    expect(run(input({ currency: "INR" })).eligible.map((e) => e.processor_id)).toEqual(["psp_b"]);
    const ghs = run(input({ currency: "GHS" }));
    expect(ghs.eligible).toEqual([]);
    expect(Object.values(reasons(ghs))).toEqual([
      "currency_not_supported",
      "currency_not_supported",
      "currency_not_supported",
    ]);
  });

  it("spec example: EUR 150 Visa with an alternative config where C is not enabled for EUR", () => {
    const alt: CapabilityRegistry = {
      ...CAPABILITY_REGISTRY_V1,
      version: "test.alt",
      accounts: CAPABILITY_REGISTRY_V1.accounts.map((a) =>
        a.processor_id === "psp_c" ? { ...a, currencies: ["USD", "GBP"] } : a,
      ),
    };
    const r = run(
      input(
        { amount_minor: 15_000, currency: "EUR" },
        { card_network: "visa", issuer_country: "DE" },
      ),
      alt,
    );
    expect(r.eligible.map((e) => e.processor_id)).toEqual(["psp_a", "psp_b"]);
    expect(reasons(r)).toEqual({ psp_c: "currency_not_enabled" });
  });

  it("network, portability, amount limits and policy exclusions carry reason codes", () => {
    expect(reasons(run(input({}, { card_network: "amex" })))).toEqual({
      psp_c: "network_not_supported",
    });
    expect(
      reasons(
        run(
          input(
            {},
            { token_type: "psp_token", token_provider: "psp_b", compatible_providers: ["psp_b"] },
          ),
        ),
      ),
    ).toEqual({
      psp_a: "credential_not_portable",
      psp_c: "credential_not_portable",
    });
    // £1,000 ≈ $1,265.82 > C's $1,000 cap.
    expect(reasons(run(input({ amount_minor: 100_000 })))).toEqual({
      psp_c: "amount_out_of_range",
    });
    expect(reasons(run(input({ amount_minor: 30, currency: "USD" })))).toMatchObject({
      psp_a: "amount_out_of_range",
    });
    expect(reasons(run(input({ allowed: ["psp_b"] })))).toEqual({
      psp_a: "not_allowed_by_policy",
      psp_c: "not_allowed_by_policy",
    });
  });

  it("mandatory rules: expired credential excludes everything; SCA region needs authentication", () => {
    const expired = run(input({}, { status: "expired" }));
    expect(expired.eligible).toEqual([]);
    expect(new Set(expired.excluded.map((e) => e.reason))).toEqual(new Set(["credential_expired"]));
    const noSca: CapabilityRegistry = {
      ...CAPABILITY_REGISTRY_V1,
      version: "test.nosca",
      accounts: CAPABILITY_REGISTRY_V1.accounts.map((a) =>
        a.processor_id === "psp_a" ? { ...a, authentication_enabled: false } : a,
      ),
    };
    expect(reasons(run(input(), noSca))).toEqual({
      psp_a: "authentication_required_not_supported",
    });
    expect(reasons(run(input({ currency: "USD" }, { issuer_country: "US" }), noSca))).toEqual({});
  });

  it("paused accounts and health gate exclude; policy cannot re-enable an excluded route", () => {
    const paused: CapabilityRegistry = {
      ...CAPABILITY_REGISTRY_V1,
      version: "test.paused",
      accounts: CAPABILITY_REGISTRY_V1.accounts.map((a) =>
        a.processor_id === "psp_b" ? { ...a, status: "paused" } : a,
      ),
    };
    expect(reasons(run(input(), paused))).toEqual({ psp_b: "account_paused" });
    expect(reasons(run(input(), CAPABILITY_REGISTRY_V1, (p) => p !== "psp_a"))).toEqual({
      psp_a: "health_blocked",
    });
    expect(
      reasons(run(input({ allowed: ["psp_c", "psp_a", "psp_b"] }, { card_network: "amex" }))),
    ).toEqual({ psp_c: "network_not_supported" });
  });

  it("eligible order follows the policy's preference order", () => {
    expect(
      run(input({ allowed: ["psp_c", "psp_a", "psp_b"] })).eligible.map((e) => e.processor_id),
    ).toEqual(["psp_c", "psp_a", "psp_b"]);
  });

  it("registry validation rejects an account enabling what the provider does not support", () => {
    const bad: CapabilityRegistry = {
      ...CAPABILITY_REGISTRY_V1,
      accounts: CAPABILITY_REGISTRY_V1.accounts.map((a) =>
        a.processor_id === "psp_c" ? { ...a, networks: ["visa", "amex"] } : a,
      ),
    };
    expect(() => validateRegistry(bad)).toThrow(/network amex not supported/);
  });

  it("pre-route metadata exposes only router-visible fields", () => {
    expect(Object.keys(preRouteMetadata({ ...cred }))).not.toContain("customer_id");
  });
});
