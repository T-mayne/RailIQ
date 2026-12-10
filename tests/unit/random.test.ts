import { describe, expect, it } from "vitest";
import { deriveSeed, rngFor } from "../../lib/random/seeded.ts";

describe("seeded randomness", () => {
  it("same seed and labels produce the same stream", () => {
    const a = rngFor(42, "outcome", "pay_000001", "psp_a");
    const b = rngFor(42, "outcome", "pay_000001", "psp_a");
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(
      Array.from({ length: 5 }, () => b.next()),
    );
  });

  it("different labels or seeds produce different streams", () => {
    expect(deriveSeed(42, "x")).not.toEqual(deriveSeed(43, "x"));
    expect(deriveSeed(42, "pay_000001", "psp_a")).not.toEqual(
      deriveSeed(42, "pay_000001", "psp_b"),
    );
  });

  it("draws are independent of call order (order-independence)", () => {
    const forward = ["p1", "p2", "p3"].map((p) => rngFor(7, p).next());
    const reverse = ["p3", "p2", "p1"].map((p) => rngFor(7, p).next()).reverse();
    expect(forward).toEqual(reverse);
  });

  it("produces values in [0,1) with a plausible mean", () => {
    const rng = rngFor(1, "uniform");
    let sum = 0;
    for (let i = 0; i < 20_000; i++) {
      const x = rng.next();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      sum += x;
    }
    expect(sum / 20_000).toBeGreaterThan(0.49);
    expect(sum / 20_000).toBeLessThan(0.51);
  });

  it("weighted() respects weights approximately and skips zero weights", () => {
    const rng = rngFor(3, "weighted");
    const counts = { a: 0, b: 0, c: 0 };
    for (let i = 0; i < 30_000; i++) counts[rng.weighted({ a: 1, b: 3, c: 0 })]++;
    expect(counts.c).toBe(0);
    expect(counts.b / 30_000).toBeGreaterThan(0.73);
    expect(counts.b / 30_000).toBeLessThan(0.77);
  });
});
