import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Webhook signature scheme for SIMULATED providers (spec §06, §14).
 *
 * Header: `t=<unix_ms>,v1=<hex HMAC-SHA256 of "<t>.<raw_body>">`.
 * Modeled on common provider schemes (timestamped HMAC over the raw payload) without
 * claiming to be any provider's exact format. Real sandbox webhooks (Stripe, M11) must use
 * that provider's official verification library over the raw request body.
 *
 * Verification rules:
 *  - always verify the RAW body bytes, never a re-serialized object;
 *  - constant-time comparison;
 *  - reject timestamps outside the tolerance window (replay protection).
 */

export const SIGNATURE_HEADER = "x-railiq-sim-signature";
export const DEFAULT_TOLERANCE_MS = 5 * 60_000;

export function signPayload(rawBody: string, secret: string, timestampMs: number): string {
  const mac = createHmac("sha256", secret).update(`${timestampMs}.${rawBody}`).digest("hex");
  return `t=${timestampMs},v1=${mac}`;
}

export type SignatureVerification =
  | { valid: true; timestamp_ms: number }
  | { valid: false; reason: "malformed_header" | "timestamp_out_of_tolerance" | "bad_signature" };

export function verifySignature(
  rawBody: string,
  header: string | undefined,
  secret: string,
  nowMs: number,
  toleranceMs = DEFAULT_TOLERANCE_MS,
): SignatureVerification {
  const match = header ? /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header) : null;
  if (!match) return { valid: false, reason: "malformed_header" };
  const timestamp = Number(match[1]);
  if (Math.abs(nowMs - timestamp) > toleranceMs) {
    return { valid: false, reason: "timestamp_out_of_tolerance" };
  }
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest();
  const given = Buffer.from(match[2]!, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { valid: false, reason: "bad_signature" };
  }
  return { valid: true, timestamp_ms: timestamp };
}
