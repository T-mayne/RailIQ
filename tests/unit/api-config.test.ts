import { describe, expect, it } from "vitest";
import { generateTestApiKey, hashApiKey, parseBearer } from "../../lib/api/keys.ts";
import { staticRoute } from "../../lib/api/payments-api.ts";
import { loadServerEnv } from "../../lib/config/env.ts";
import { PROCESSOR_ACCOUNTS_V1 } from "../../lib/config/processor-accounts.ts";
import type { CredentialRow } from "../../lib/store/types.ts";

describe("test API keys", () => {
  it("generates rk_test_ keys whose hash is stored, never the key", () => {
    const k = generateTestApiKey();
    expect(k.key).toMatch(/^rk_test_[A-Za-z0-9_-]{43}$/);
    expect(k.hash).toBe(hashApiKey(k.key));
    expect(k.hash).not.toContain(k.key.slice(8));
    expect(parseBearer(`Bearer ${k.key}`)).toEqual({ ok: true, key: k.key });
  });

  it("rejects live-looking, malformed and missing keys", () => {
    expect(parseBearer("Bearer sk_live_123")).toEqual({ ok: false, reason: "live_key_rejected" });
    expect(parseBearer("Bearer rk_live_123")).toEqual({ ok: false, reason: "live_key_rejected" });
    expect(parseBearer("Basic abc")).toEqual({ ok: false, reason: "malformed" });
    expect(parseBearer(null)).toEqual({ ok: false, reason: "missing" });
  });
});

describe("server environment", () => {
  it("defaults to simulation and accepts a local database URL", () => {
    expect(loadServerEnv({})).toEqual({ RAILIQ_ENVIRONMENT: "simulation" });
    expect(
      loadServerEnv({ DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres" })
        .DATABASE_URL,
    ).toBeDefined();
  });

  it("refuses remote databases and never echoes the value in errors", () => {
    const secretUrl = "postgresql://user:hunter2@db.example.com:5432/prod";
    expect(() => loadServerEnv({ DATABASE_URL: secretUrl })).toThrow(/DATABASE_URL/);
    try {
      loadServerEnv({ DATABASE_URL: secretUrl });
    } catch (e) {
      expect(String(e)).not.toContain("hunter2");
    }
    expect(() => loadServerEnv({ RAILIQ_ENVIRONMENT: "production" })).toThrow();
  });
});

describe("static route (M3 policy)", () => {
  const base: CredentialRow = {
    credential_id: "cred_1",
    customer_id: "cus_1",
    issuer_country: "US",
    card_network: "visa",
    funding_type: "credit",
    token_type: "network_token",
    token_provider: null,
    status: "active",
    compatible_providers: ["psp_a", "psp_b", "psp_c"],
    supports_authentication: true,
  };
  const all = () => true;
  const pref = ["psp_a", "psp_b", "psp_c"] as const;

  it("takes the first eligible processor in preference order and records exclusions", () => {
    expect(staticRoute(base, "USD", [...pref], PROCESSOR_ACCOUNTS_V1, all)).toMatchObject({
      ok: true,
      processor: "psp_a",
      excluded: [],
    });
    const r = staticRoute(base, "INR", [...pref], PROCESSOR_ACCOUNTS_V1, all);
    expect(r).toMatchObject({
      ok: true,
      processor: "psp_b",
      excluded: [{ processor: "psp_a", reason: "currency_not_supported" }],
    });
  });

  it("respects network, credential compatibility and PSP-token ownership", () => {
    expect(
      staticRoute({ ...base, card_network: "amex" }, "GBP", ["psp_c"], PROCESSOR_ACCOUNTS_V1, all),
    ).toMatchObject({ ok: false, excluded: [{ reason: "network_not_supported" }] });
    expect(
      staticRoute(
        { ...base, compatible_providers: ["psp_c"] },
        "USD",
        [...pref],
        PROCESSOR_ACCOUNTS_V1,
        all,
      ),
    ).toMatchObject({ ok: true, processor: "psp_c" });
    expect(
      staticRoute(
        { ...base, token_type: "psp_token", token_provider: "psp_b" },
        "USD",
        [...pref],
        PROCESSOR_ACCOUNTS_V1,
        all,
      ),
    ).toMatchObject({
      ok: true,
      processor: "psp_b",
      excluded: [{ reason: "token_belongs_to_other_provider" }],
    });
  });

  it("expired credentials and unconfigured processors are never routed", () => {
    expect(
      staticRoute({ ...base, status: "expired" }, "USD", [...pref], PROCESSOR_ACCOUNTS_V1, all),
    ).toMatchObject({ ok: false, reason: "credential_expired" });
    expect(staticRoute(base, "USD", ["psp_a"], PROCESSOR_ACCOUNTS_V1, () => false)).toMatchObject({
      ok: false,
      reason: "no_eligible_route",
    });
  });
});
