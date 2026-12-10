/**
 * Deterministic, order-independent pseudo-randomness.
 *
 * Every random draw in RailIQ's simulation is derived from a root seed plus a list of
 * stable labels (e.g. seed=42, "outcome", "pay_000001", "psp_a"). Because the stream for
 * a given label tuple does not depend on how many other draws happened before it, the
 * order in which strategies or payments are executed cannot change underlying outcomes.
 *
 * Not cryptographically secure — simulation only.
 */

/** 32-bit FNV-1a hash of a string. */
function fnv1a(input: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Final avalanche mix (from MurmurHash3 fmix32). */
function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Derive a 128-bit (4 x 32-bit) seed from a root seed and labels. */
export function deriveSeed(root: number | string, ...labels: Array<string | number>): number[] {
  const key = [String(root), ...labels.map(String)].join("␟"); // unit separator
  return [0x9e3779b9, 0x243f6a88, 0xb7e15162, 0x6a09e667].map((salt) => fmix32(fnv1a(key, salt)));
}

/** sfc32 generator: small, fast, good statistical quality for simulation. */
export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number[]) {
    [this.a = 1, this.b = 2, this.c = 3, this.d = 4] = seed;
    for (let i = 0; i < 12; i++) this.nextUint32(); // warm-up
  }

  nextUint32(): number {
    this.a >>>= 0;
    this.b >>>= 0;
    this.c >>>= 0;
    this.d >>>= 0;
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /** Uniform in [0, 1). */
  next(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Uniform integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Bernoulli trial. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  /** Standard normal via Box–Muller. */
  normal(): number {
    let u = 0;
    while (u === 0) u = this.next();
    const v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Pick a key from a weight map. Weights need not sum to 1. Deterministic key order. */
  weighted<K extends string>(weights: Readonly<Record<K, number>>): K {
    const entries = (Object.entries(weights) as Array<[K, number]>).filter(([, w]) => w > 0);
    const total = entries.reduce((s, [, w]) => s + w, 0);
    if (total <= 0) throw new Error("weighted(): no positive weights");
    let r = this.next() * total;
    for (const [k, w] of entries) {
      r -= w;
      if (r < 0) return k;
    }
    return entries[entries.length - 1]![0];
  }
}

/** Convenience: an Rng for a root seed plus labels. */
export function rngFor(root: number | string, ...labels: Array<string | number>): Rng {
  return new Rng(deriveSeed(root, ...labels));
}
