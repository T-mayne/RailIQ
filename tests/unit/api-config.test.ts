import { describe, expect, it } from "vitest";
import { generateTestApiKey, hashApiKey, parseBearer } from "../../lib/api/keys.ts";
import { loadServerEnv } from "../../lib/config/env.ts";
import { SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../../lib/eligibility/registry.ts";
import { emptyModel } from "../../lib/estimation/hierarchical.ts";
import type { CurrencyCode } from "../../lib/money/currency.ts";
import { PRICING_BOOK_V1 } from "../../lib/pricing/agreements.ts";
import { evaluateRoutes } from "../../lib/routing/candidates.ts";
import { selectRoute } from "../../lib/routing/strategies.ts";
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
    expect(loadServerEnv({})).toEqual({
      RAILIQ_ENVIRONMENT: "simulation",
      RAILIQ_DEPLOYMENT: "local",
      RAILIQ_WORKER_INTERVAL_MS: 5_000,
    });
    expect(loadServerEnv({ RAILIQ_WORKER_INTERVAL_MS: "0" }).RAILIQ_WORKER_INTERVAL_MS).toBe(0);
    expect(() => loadServerEnv({ RAILIQ_SIM_WEBHOOK_SECRET: "whsec_live_x" })).toThrow(
      /RAILIQ_SIM_WEBHOOK_SECRET/,
    );
    expect(
      loadServerEnv({ DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres" })
        .DATABASE_URL,
    ).toBeDefined();
  });

  it("refuses remote databases and never echoes the value in errors", () => {
    const secretUrl = "postgresql://user:hunter2@db.example.com:5432/prod"; // security-scan: allow-fixture
    expect(() => loadServerEnv({ DATABASE_URL: secretUrl })).toThrow(/DATABASE_URL/);
    try {
      loadServerEnv({ DATABASE_URL: secretUrl });
    } catch (e) {
      expect(String(e)).not.toContain("hunter2");
    }
    expect(() => loadServerEnv({ RAILIQ_ENVIRONMENT: "production" })).toThrow();
  });

  it("public_demo allows a hosted database only over TLS and requires every server secret", () => {
    const secrets = {
      RAILIQ_SESSION_SECRET: "sess_sim_" + "a".repeat(43),
      RAILIQ_ADMIN_TOKEN: "adm_test_" + "b".repeat(43),
      RAILIQ_SIM_WEBHOOK_SECRET: "whsec_sim_" + "c".repeat(43),
      RAILIQ_PUBLIC_ORIGIN: "https://railiq.example.app",
    };
    const hosted = "postgresql://app:pw@db.example.com:5432/postgres"; // security-scan: allow-fixture
    const demo = { RAILIQ_DEPLOYMENT: "public_demo", ...secrets };
    expect(
      loadServerEnv({ ...demo, DATABASE_URL: `${hosted}?sslmode=require` }).RAILIQ_DEPLOYMENT,
    ).toBe("public_demo");
    expect(() => loadServerEnv({ ...demo, DATABASE_URL: hosted })).toThrow(/DATABASE_URL/);
    expect(() => loadServerEnv({ ...demo, DATABASE_URL: `${hosted}?sslmode=prefer` })).toThrow(
      /DATABASE_URL/,
    );
    expect(() =>
      loadServerEnv({
        RAILIQ_DEPLOYMENT: "public_demo",
        DATABASE_URL: `${hosted}?sslmode=require`,
      }),
    ).toThrow(/RAILIQ_SESSION_SECRET/);
    expect(() => loadServerEnv({ ...demo })).toThrow(/DATABASE_URL/);
    // Local mode still refuses a hosted database, even with TLS.
    expect(() => loadServerEnv({ DATABASE_URL: `${hosted}?sslmode=require` })).toThrow(
      /DATABASE_URL/,
    );
  });
});

describe("routing evaluation + static selection (M4)", () => {
  const base: CredentialRow = {
    credential_id: "cred_1",
    customer_id: "cus_1",
    issuer_id: "iss_us_a",
    issuer_country: "US",
    card_network: "visa",
    funding_type: "credit",
    token_type: "network_token",
    token_provider: null,
    status: "active",
    compatible_providers: ["psp_a", "psp_b", "psp_c"],
    supports_authentication: true,
  };
  const deps = {
    registry: CAPABILITY_REGISTRY_V1,
    pricing: PRICING_BOOK_V1,
    fx: SYNTHETIC_FX_V1,
    model: emptyModel(0.9),
  };
  const evalFor = (c: CredentialRow, currency: CurrencyCode, amount_minor = 10_000) =>
    evaluateRoutes(
      {
        merchant_id: "merchant_nova",
        amount_minor,
        currency,
        at: "2026-11-05T10:00:00.000Z",
        credential: c,
        allowed: ["psp_a", "psp_b", "psp_c"],
        margin_bps: 3000,
      },
      deps,
    );

  it("scores every eligible candidate (fee, p, contribution) and selects by preference", () => {
    const e = evalFor(base, "USD");
    expect(
      e.candidates.map((c) => [
        c.processor_id,
        c.fee.success_fee_minor,
        c.expected_contribution_minor,
      ]),
    ).toEqual([
      ["psp_a", 320, 2412], // 0.9 × (3000 − 320) = 2412
      ["psp_b", 280, 2448],
      ["psp_c", 250, 2475], // 0.9 × 2750 − 0.1 × 5 = 2474.5 → 2475 (HALF_UP)
    ]);
    expect(e.candidates[0]!.estimate).toMatchObject({
      fallback_level: "merchant_fallback",
      trials: 0,
    });
    expect(e.versions).toMatchObject({
      registry: "novacommerce.capabilities.v1",
      pricing_book: "novacommerce.pricing.v1",
    });
    expect(
      selectRoute(e, "static_primary", {
        preference: ["psp_a", "psp_b", "psp_c"],
        payment_id: "pay_x",
      }),
    ).toMatchObject({
      selected: { processor_id: "psp_a" },
      tie_break_rule: "merchant_preference_order",
      selection_propensity: 1,
    });
  });

  it("never scores excluded processors and selects nothing when none are eligible", () => {
    const inr = evalFor(base, "INR");
    expect(inr.candidates.map((c) => c.processor_id)).toEqual(["psp_b"]);
    expect(inr.excluded.map((x) => [x.processor_id, x.reason])).toEqual([
      ["psp_a", "currency_not_supported"],
      ["psp_c", "currency_not_supported"],
    ]);
    const expired = evalFor({ ...base, status: "expired" }, "USD");
    expect(expired.candidates).toEqual([]);
    expect(
      selectRoute(expired, "expected_contribution", { preference: ["psp_a"], payment_id: "pay_x" }),
    ).toMatchObject({
      selected: null,
      selection_propensity: 0,
    });
  });

  it("excludes a candidate with no active pricing agreement", () => {
    const e = evaluateRoutes(
      {
        merchant_id: "merchant_nova",
        amount_minor: 10_000,
        currency: "USD",
        at: "2025-06-01T00:00:00.000Z",
        credential: base,
        allowed: ["psp_a", "psp_b", "psp_c"],
        margin_bps: 3000,
      },
      deps,
    );
    expect(e.candidates).toEqual([]);
    expect(new Set(e.excluded.map((x) => x.reason))).toEqual(new Set(["no_pricing_agreement"]));
  });
});

describe("public demo origin and cookies", () => {
  it("rejects a non-https public origin and adds Secure to hosted session cookies", async () => {
    const { loadServerEnv } = await import("../../lib/config/env.ts");
    expect(() =>
      loadServerEnv({
        RAILIQ_DEPLOYMENT: "local",
        RAILIQ_PUBLIC_ORIGIN: "http://railiq.example.app",
      }),
    ).toThrow(/RAILIQ_PUBLIC_ORIGIN/);
    const { sessionCookie, clearedSessionCookie } = await import("../../lib/auth/session.ts");
    expect(sessionCookie("t", 1000, true)).toMatch(/; Secure$/);
    expect(sessionCookie("t", 1000)).not.toMatch(/Secure/);
    expect(clearedSessionCookie(true)).toMatch(/; Secure$/);
  });
});

describe("public demo requires its public origin", () => {
  it("refuses to start without RAILIQ_PUBLIC_ORIGIN", async () => {
    const { loadServerEnv } = await import("../../lib/config/env.ts");
    expect(() =>
      loadServerEnv({
        RAILIQ_DEPLOYMENT: "public_demo",
        DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
        RAILIQ_SESSION_SECRET: "sess_sim_" + "a".repeat(43),
        RAILIQ_ADMIN_TOKEN: "adm_test_" + "b".repeat(43),
        RAILIQ_SIM_WEBHOOK_SECRET: "whsec_sim_" + "c".repeat(43),
      }),
    ).toThrow(/RAILIQ_PUBLIC_ORIGIN/);
  });
});
