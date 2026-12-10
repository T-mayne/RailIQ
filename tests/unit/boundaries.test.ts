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

  it("lib/ stays framework-agnostic (no server/, app/, next or react imports)", () => {
    const offenders = filesUnder("lib").filter((f) =>
      /from\s+["']([^"']*\/(server|app)\/|next(\/|["'])|react["'/])/.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("server modules that wire the simulator are marked server-only", () => {
    for (const f of filesUnder("server")) {
      const src = readFileSync(f, "utf8");
      if (/simulator\//.test(src)) expect(src, f).toMatch(/^import "server-only";/m);
    }
  });

  it("no source file contains a live-mode secret pattern", () => {
    const files = [
      ...filesUnder("lib"),
      ...filesUnder("simulator"),
      ...filesUnder("scripts"),
      ...filesUnder("server"),
    ];
    const offenders = files.filter((f) =>
      /(sk_live_[0-9a-zA-Z]{8,}|rk_live_[0-9a-zA-Z]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/.test(
        readFileSync(f, "utf8"),
      ),
    );
    expect(offenders).toEqual([]);
  });
});
