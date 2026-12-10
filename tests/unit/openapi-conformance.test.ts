import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PAYMENT_STATUSES } from "../../lib/payments/state-machine.ts";

/**
 * Text-level conformance between the implemented API (lib/api/payments-api.ts) and the
 * OpenAPI contract. Lightweight by design (no YAML/OpenAPI dependency); it catches drift in
 * routes, status enums and error codes.
 */
const yaml = readFileSync("docs/openapi/openapi.yaml", "utf8");
const api = [
  "lib/api/payments-api.ts",
  "lib/api/read-api.ts",
  "lib/api/ops-api.ts",
  "lib/api/http.ts",
]
  .map((f) => readFileSync(f, "utf8"))
  .join("\n");

function enumBlock(after: string): string[] {
  const i = yaml.indexOf(after);
  expect(i, `anchor ${after}`).toBeGreaterThan(-1);
  const m = /enum:\s*\[([^\]]*)\]/s.exec(yaml.slice(i));
  return m![1]!
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

describe("OpenAPI conformance (implemented routes)", () => {
  it("documents every implemented route and method", () => {
    for (const [path, method] of [
      ["/payments:", "post:"],
      ["/payments/{payment_id}:", "get:"],
      ["/payments/{payment_id}/attempts:", "get:"],
      ["/payments/{payment_id}/capture:", "post:"],
      ["/payments/{payment_id}/cancel:", "post:"],
      ["/payments/{payment_id}/authentication:", "post:"],
      ["/webhooks/providers/{provider}:", "post:"],
      ["/payments/{payment_id}/trace:", "get:"],
      ["/analytics/summary:", "get:"],
      ["/analytics/breakdown:", "get:"],
      ["/analytics/definitions:", "get:"],
      ["/runs:", "get:"],
      ["/session:", "post:"],
      ["/me:", "get:"],
      ["/processors:", "get:"],
      ["/simulation/conditions:", "get:"],
      ["/routing/policies:", "get:"],
      ["/routing/policies/{policy_id}/activate:", "post:"],
      ["/routing/policies/{policy_id}/rollback:", "post:"],
      ["/routing/preview:", "post:"],
      ["/audit:", "get:"],
      ["/credentials:", "get:"],
    ] as const) {
      const i = yaml.indexOf(`\n  ${path}\n`);
      expect(i, path).toBeGreaterThan(-1);
      expect(
        yaml
          .slice(i + path.length + 3)
          .trimStart()
          .startsWith(method),
        `${path} ${method}`,
      ).toBe(true);
    }
  });

  it("payment status enum matches the state machine exactly", () => {
    expect(enumBlock("    Payment:\n").sort()).toEqual([...PAYMENT_STATUSES].sort());
  });

  it("every error code the API can emit is in the contract", () => {
    const emitted = new Set(
      [...api.matchAll(/new ApiError\(\s*\d+,\s*"([a-z_]+)"/g)].map((m) => m[1]!),
    );
    emitted.add("database_not_configured"); // server/runtime.ts
    const documented = new Set(enumBlock("            code:\n"));
    expect([...emitted].filter((c) => !documented.has(c))).toEqual([]);
    expect(emitted.size).toBeGreaterThan(10);
  });
});
