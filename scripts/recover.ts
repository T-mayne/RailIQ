/**
 * Run recovery once on the running local server (M5):
 *   npm run recover [-- http://localhost:3000]
 *
 * The simulated providers live inside the server process, so recovery must run there too:
 * this CLI calls POST /api/internal/recover with RAILIQ_ADMIN_TOKEN from .env.local
 * (simulation-only; never printed). Since M6 the server's background worker also runs
 * recovery every few seconds; this command is for an immediate, visible pass.
 */
import { internalCall } from "./internal-call.ts";

const r = await internalCall("/recover", {}, process.argv[2]);
console.log(JSON.stringify({ http: r.http, ...r.json }, null, 2));
if (r.http !== 200) process.exitCode = 1;
