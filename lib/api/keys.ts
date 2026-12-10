import { createHash, randomBytes } from "node:crypto";

/**
 * Merchant test API keys. Format: `rk_test_<32 random bytes, base64url>`.
 * Only the SHA-256 hash is stored (a 256-bit random key needs no salt or slow hash: there is
 * nothing to brute-force). Anything that looks like a live key is rejected outright.
 */
export const TEST_KEY_PREFIX = "rk_test_";
const KEY_PATTERN = /^rk_test_[A-Za-z0-9_-]{43}$/;
const LIVE_PATTERN = /^(rk|sk|pk)_live_/;

export function generateTestApiKey(): { key: string; hash: string; prefix: string } {
  const key = TEST_KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, hash: hashApiKey(key), prefix: key.slice(0, 12) };
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export type BearerParse =
  { ok: true; key: string } | { ok: false; reason: "missing" | "malformed" | "live_key_rejected" };

export function parseBearer(header: string | null): BearerParse {
  if (!header) return { ok: false, reason: "missing" };
  const m = /^Bearer\s+(\S+)$/.exec(header.trim());
  if (!m) return { ok: false, reason: "malformed" };
  const key = m[1]!;
  if (LIVE_PATTERN.test(key)) return { ok: false, reason: "live_key_rejected" };
  if (!KEY_PATTERN.test(key)) return { ok: false, reason: "malformed" };
  return { ok: true, key };
}
