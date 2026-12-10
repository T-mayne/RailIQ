import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : p.endsWith(".ts") ? [p] : [];
  });
}

describe("architectural boundaries", () => {
  it("RailIQ orchestration code (lib/) never imports simulator internals", () => {
    const offenders = filesUnder("lib").filter((f) =>
      /from\s+["'][^"']*simulator\//.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("no source file contains a live-mode secret pattern", () => {
    const files = [...filesUnder("lib"), ...filesUnder("simulator"), ...filesUnder("scripts")];
    const offenders = files.filter((f) =>
      /(sk_live_[0-9a-zA-Z]{8,}|rk_live_[0-9a-zA-Z]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/.test(
        readFileSync(f, "utf8"),
      ),
    );
    expect(offenders).toEqual([]);
  });
});
