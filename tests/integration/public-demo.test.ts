import { afterEach, describe, expect, it } from "vitest";
import {
  BASE,
  makeHarness,
  sessionHeader,
  STATIC_NO_FAILOVER,
  type Harness,
} from "../fixtures/api.ts";

/**
 * ADR-045 public demo mode: every role may read, export and submit simulated payments, and
 * nothing else; payment creation is rate-limited per client address.
 */
const ORIGIN = "http://localhost";

describe("public demo mode", () => {
  let h: Harness;
  afterEach(async () => {
    await h?.close();
  });

  const as = (
    userId: string,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    h.handler(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          cookie: sessionHeader(h, userId),
          origin: ORIGIN,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );

  const payment = (n: number, ip: string, spoofed = `10.9.${n}.1`) =>
    as(
      "usr_demo_admin",
      "POST",
      "/payments",
      {
        order_id: `order_demo_${ip}_${n}`,
        amount_minor: 2_500,
        currency: "USD",
        credential_id: h.credentials[n % h.credentials.length]!.credential_id,
      },
      { "idempotency-key": `demo_${ip}_${n}`, "x-forwarded-for": `${spoofed}, ${ip}` },
    );

  it("admin keeps only read, export and simulate; everything else is refused by the server", async () => {
    h = await makeHarness("memory", { credentialCount: 20, experiments: true, publicDemo: true });
    const me = await (await as("usr_demo_admin", "GET", "/me")).json();
    expect(me.public_demo).toBe(true);
    expect([...me.permissions].sort()).toEqual(["export", "read", "simulate"]);

    const refused = [
      await as("usr_demo_admin", "POST", "/simulation/conditions", {
        provider: "psp_a",
        preset: "outage",
        duration_s: 60,
      }),
      await as("usr_demo_admin", "POST", "/routing/policies", {
        ...STATIC_NO_FAILOVER,
        strategy: "least_cost",
      }),
      await as("usr_demo_analyst", "POST", "/experiments", {
        scenario_id: "normal",
        size: 200,
        seeds: [1],
        arms: [{ strategy: "static_failover" }, { strategy: "least_cost" }],
      }),
    ];
    for (const r of refused) {
      expect(r.status).toBe(403);
      expect((await r.json()).error.code).toBe("disabled_in_public_demo");
    }
    expect((await as("usr_demo_viewer", "GET", "/simulation/conditions")).status).toBe(200);
  });

  it("simulated payments work and are limited to 20 per client address per 10 minutes", async () => {
    h = await makeHarness("memory", { credentialCount: 20, publicDemo: true });
    for (let i = 0; i < 20; i++) expect((await payment(i, "203.0.113.7")).status).toBeLessThan(300);
    const limited = await payment(20, "203.0.113.7");
    expect(limited.status).toBe(429);
    const body = await limited.json();
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.details.retry_after_s).toBeGreaterThan(0);
    // A client-supplied X-Forwarded-For entry cannot dodge the limit (the router appends the real one).
    expect((await payment(21, "203.0.113.7", "198.18.0.1")).status).toBe(429);
    // Another visitor is unaffected.
    expect((await payment(0, "198.51.100.9")).status).toBeLessThan(300);
  });

  it("outside public demo mode nothing changes", async () => {
    h = await makeHarness("memory", { credentialCount: 5 });
    const me = await (await as("usr_demo_admin", "GET", "/me")).json();
    expect(me.public_demo).toBe(false);
    expect(me.permissions).toContain("control_simulation");
    for (let i = 0; i < 22; i++) expect((await payment(i, "203.0.113.7")).status).toBeLessThan(300);
  });
});
