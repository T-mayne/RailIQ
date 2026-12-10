import { readEnvLocal } from "./env-local.ts";

/** POST to a simulation-only internal endpoint of the running server with the admin token. */
export async function internalCall(
  path: string,
  body: unknown = {},
  base = process.env.RAILIQ_BASE_URL ?? "http://localhost:3000",
) {
  const env = readEnvLocal();
  if (!env.RAILIQ_ADMIN_TOKEN)
    throw new Error("RAILIQ_ADMIN_TOKEN missing; re-run `npm run db:seed`");
  const r = await fetch(`${base}/api/internal${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RAILIQ_ADMIN_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { http: r.status, json: (await r.json()) as Record<string, unknown> };
}
