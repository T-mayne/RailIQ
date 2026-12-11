import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** SHA-256 over every source file that can affect results (identifies uncommitted code too). */
export function sourceSha256(root = process.cwd()): string {
  const h = createHash("sha256");
  const walk = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
    );
  for (const f of ["lib", "simulator", "scripts"].flatMap(walk).sort())
    h.update(f)
      .update("\0")
      .update(readFileSync(join(root, f)))
      .update("\0");
  return h.digest("hex");
}

/** Software fingerprint for experiment manifests: git commit, dirty flag, source hash. */
export function softwareFingerprint(root = process.cwd()) {
  const source_sha256 = sourceSha256(root);
  try {
    const opts = {
      encoding: "utf8" as const,
      cwd: root,
      stdio: ["ignore", "pipe", "ignore"] as never,
    };
    const commit = execSync("git rev-parse --short=12 HEAD", opts).trim();
    const dirty = execSync("git status --porcelain", opts).trim().length > 0;
    return { commit, dirty, source_sha256 };
  } catch {
    return { commit: "unknown", dirty: true, source_sha256 };
  }
}
