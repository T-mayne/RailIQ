/**
 * Run recovery once on the running local server (M5):
 *   npm run recover [-- http://localhost:3000]
 *
 * The simulated providers live inside the server process, so recovery must run there too:
 * this CLI calls POST /api/internal/recover with RAILIQ_ADMIN_TOKEN from .env.local
 * (simulation-only; never printed). It finishes operations whose lease expired (crashed
 * requests) and re-checks due unresolved items with backoff; exhausted items need review.
 */
import { readEnvLocal } from "./env-local.ts";

const env = readEnvLocal();
const base = process.argv[2] ?? "http://localhost:3000";
if (!env.RAILIQ_ADMIN_TOKEN)
  throw new Error("RAILIQ_ADMIN_TOKEN missing; re-run `npm run db:seed`");
const r = await fetch(`${base}/api/internal/recover`, {
  method: "POST",
  headers: { authorization: `Bearer ${env.RAILIQ_ADMIN_TOKEN}` },
});
console.log(JSON.stringify({ http: r.status, ...((await r.json()) as object) }, null, 2));
if (!r.ok) process.exitCode = 1;
