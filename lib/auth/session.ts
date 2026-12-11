import { createHmac, timingSafeEqual } from "node:crypto";
import type { Role, Scope } from "../store/types.ts";

/**
 * Local demo sessions (M7, ADR-034). Synthetic users only, no passwords: signing in means
 * choosing one of the seeded roles. The cookie is an HMAC-signed, expiring token; the server
 * re-reads the user (and role) from the database on every request, so a disabled user or a
 * role change takes effect immediately. Real authentication arrives with deployment (M14).
 */
export const SESSION_COOKIE = "railiq_session";
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const LIVE_RUN_ID = "run_live_simulation";

export const DEMO_USERS = [
  { user_id: "usr_demo_viewer", display_name: "Vera Viewer (synthetic)", role: "viewer" },
  { user_id: "usr_demo_analyst", display_name: "Ari Analyst (synthetic)", role: "analyst" },
  { user_id: "usr_demo_admin", display_name: "Ada Admin (synthetic)", role: "admin" },
] as const satisfies ReadonlyArray<{ user_id: string; display_name: string; role: Role }>;

export interface SessionClaims {
  user_id: string;
  issued_at: number;
  expires_at: number;
}

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const mac = (payload: string, secret: string) =>
  createHmac("sha256", secret).update(`railiq.session.v1.${payload}`).digest("base64url");

export function signSession(userId: string, secret: string, nowMs: number): string {
  const claims: SessionClaims = {
    user_id: userId,
    issued_at: nowMs,
    expires_at: nowMs + SESSION_TTL_MS,
  };
  const payload = b64(JSON.stringify(claims));
  return `${payload}.${mac(payload, secret)}`;
}

/** Returns the claims when the token is authentic and unexpired, otherwise null. */
export function verifySession(
  token: string | undefined,
  secret: string,
  nowMs: number,
): SessionClaims | null {
  if (!token) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const expected = Buffer.from(mac(payload, secret));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SessionClaims;
    if (typeof c.user_id !== "string" || !/^usr_[a-z0-9_]+$/.test(c.user_id)) return null;
    if (!Number.isFinite(c.expires_at) || c.expires_at <= nowMs) return null;
    return c;
  } catch {
    return null;
  }
}

export function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

/** `secure` adds the Secure attribute (hosted over HTTPS, ADR-045). */
export function sessionCookie(token: string, maxAgeMs = SESSION_TTL_MS, secure = false): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? "; Secure" : ""}`;
}
export const clearedSessionCookie = (secure = false) =>
  `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;

// ------------------------------------------------------------------------------- permissions

/** Server-side permission table. Checked on every action, independent of the UI. */
export const PERMISSIONS = {
  read: ["viewer", "analyst", "admin"],
  export: ["viewer", "analyst", "admin"],
  simulate: ["analyst", "admin"],
  draft_policy: ["analyst", "admin"],
  run_experiment: ["analyst", "admin"],
  activate_policy: ["admin"],
  control_simulation: ["admin"],
  run_recovery: ["admin"],
} as const satisfies Record<string, readonly Role[]>;
export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission): boolean =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

export interface Principal extends Scope {
  kind: "api_key" | "session";
  /** API keys act as the merchant integration: they may read and create payments, nothing administrative. */
  role: Role | "integration";
  user_id: string | null;
  key_id: string | null;
}
