import { existsSync, readFileSync } from "node:fs";

/** Read .env.local (git-ignored) without printing anything. */
export function readEnvLocal(path = ".env.local"): Record<string, string> {
  if (!existsSync(path)) throw new Error(`${path} not found; run \`npm run db:seed\` first`);
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}
