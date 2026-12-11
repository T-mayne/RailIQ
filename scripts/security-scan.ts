/**
 * M8b secret scan (no new dependency; ADR-044). Scans every git-tracked and untracked-but-not-
 * ignored file plus the Next.js build output (.next, excluding its cache) for:
 *   - live-mode key shapes (sk_live_…, rk_live_…, pk_live_…), real-shaped RailIQ test keys,
 *     private-key blocks, AWS access keys, credentialed connection strings;
 *   - lines marked `security-scan: allow-fixture` are deliberate fakes in tests;
 *   - the exact values of every secret in .env.local (so a leaked local secret is found even if
 *     it matches no pattern). Values are never printed: only file, line and rule.
 *
 *   npm run security:scan     exit 1 on any finding
 */
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readEnvLocal } from "./env-local.ts";

const RULES: Array<{ id: string; re: RegExp }> = [
  { id: "live_key", re: /\b(sk|rk|pk)_live_[A-Za-z0-9]{10,}/ },
  { id: "railiq_test_key", re: /\brk_test_[A-Za-z0-9_-]{43}\b/ },
  { id: "private_key_block", re: /-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----/ },
  { id: "aws_access_key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    id: "credentialed_url",
    re: /\b(postgres(ql)?|mysql|redis|mongodb(\+srv)?):\/\/[^:\s/'"`]+:[^@\s'"`]+@[^\s'"`]+/,
  },
];
/** The local Supabase stack's published default (127.0.0.1 only; not a secret). */
const ALLOWED = [/postgres(ql)?:\/\/postgres:postgres@(127\.0\.0\.1|localhost)(:\d+)?\//];

function files(): string[] {
  const git = (args: string) =>
    execSync(`git ${args}`, { encoding: "utf8" }).split("\n").filter(Boolean);
  const out = [...git("ls-files"), ...git("ls-files --others --exclude-standard")];
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return p.endsWith(join(".next", "cache")) ? [] : walk(p);
      return [p];
    });
  if (existsSync(".next")) out.push(...walk(".next"));
  return [...new Set(out)].filter((f) => existsSync(f) && statSync(f).isFile());
}

const env = readEnvLocal();
const secretValues = Object.entries(env)
  .filter(([k, v]) => v && v.length >= 16 && !/^(NEXT_PUBLIC_|RAILIQ_WORKER_)/.test(k))
  .filter(([, v]) => !ALLOWED.some((a) => a.test(v!)))
  .map(([k, v]) => ({ key: k, value: v! }));

const findings: string[] = [];
let scanned = 0;
for (const f of files()) {
  if (f === ".env.local" || f.endsWith(".png") || f.endsWith(".ico") || f.endsWith(".woff2"))
    continue;
  const size = statSync(f).size;
  if (size > 20 * 1024 * 1024) continue;
  const text = readFileSync(f, "utf8");
  scanned++;
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    // Deliberate fake fixtures (e.g. a live-key rejection test) carry an explicit marker.
    if (line.includes("security-scan: allow-fixture")) return;
    for (const r of RULES) {
      const m = r.re.exec(line);
      if (m && !ALLOWED.some((a) => a.test(m[0]))) findings.push(`${f}:${i + 1} ${r.id}`);
    }
    for (const s of secretValues)
      if (line.includes(s.value)) findings.push(`${f}:${i + 1} env_value:${s.key}`);
  });
}

console.log(
  `scanned ${scanned} files (tracked, untracked-not-ignored, .next build output); ${secretValues.length} .env.local secret values checked`,
);
if (findings.length) {
  console.log(`${findings.length} finding(s):`);
  for (const f of findings) console.log(`  ${f}`);
  process.exitCode = 1;
} else console.log("no findings");
