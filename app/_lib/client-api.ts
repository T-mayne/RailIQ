"use client";

/**
 * Browser-side calls to the SAME merchant API (same origin, session cookie, server-side role
 * checks). The UI never decides what is allowed: it shows the server's answer, including 403s.
 */
export interface ApiResult<T = unknown> {
  ok: boolean;
  status: number;
  body: T & { error?: { code: string; message: string; details?: { problems?: string[] } } };
}

export async function apiSend<T = unknown>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResult<T>> {
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (res.status === 401) window.location.href = "/login";
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: { code: "invalid_response", message: text.slice(0, 200) } };
  }
  return { ok: res.ok, status: res.status, body: parsed as ApiResult<T>["body"] };
}

export function errorText(r: ApiResult): string {
  const e = r.body.error;
  if (!e) return `Request failed (${r.status})`;
  const problems = e.details?.problems?.length ? `: ${e.details.problems.join("; ")}` : "";
  return `${e.message}${problems} (${r.status} ${e.code})`;
}

export const newIdempotencyKey = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
