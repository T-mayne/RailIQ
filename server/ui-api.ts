import "server-only";
import { cookies } from "next/headers.js";
import { redirect } from "next/navigation.js";
import { SESSION_COOKIE } from "../lib/auth/session.ts";
import { getApiHandler } from "./runtime.ts";

/**
 * Server components read data through the SAME merchant API handler as integrations
 *. The visitor's session cookie is
 * forwarded; the handler enforces role and scope. No direct database access from pages.
 */
export class UiApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function apiGet<T>(
  path: string,
  params?: Record<string, string | undefined>,
): Promise<T> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  const url = new URL(`http://railiq.internal/api/v1${path}`);
  for (const [k, v] of Object.entries(params ?? {})) if (v) url.searchParams.set(k, v);
  const res = await getApiHandler()(
    new Request(url, { headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {} }),
  );
  if (res.status === 401) redirect("/login");
  const body = (await res.json()) as T & { error?: { code: string; message: string } };
  if (!res.ok)
    throw new UiApiError(
      res.status,
      body.error?.code ?? "error",
      body.error?.message ?? "Request failed",
    );
  return body;
}

export interface Me {
  kind: "session" | "api_key";
  role: "viewer" | "analyst" | "admin" | "integration";
  user: { user_id: string; display_name: string } | null;
  scope: { merchant_id: string; environment: string };
  permissions: string[];
  /** ADR-045: hosted public demo; shared-state mutations are disabled for every role. */
  public_demo: boolean;
}

export const getMe = () => apiGet<Me>("/me");
