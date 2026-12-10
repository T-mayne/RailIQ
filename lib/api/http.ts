import { z } from "zod";

/** Shared HTTP plumbing for the merchant API (payments, read API, sessions). */
export const MAX_BODY_BYTES = 64 * 1024;

// ------------------------------------------------------------------ HTTP plumbing

export interface Ctx {
  request_id: string;
  correlation_id: string | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly payment_id: string | null = null,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export function errorBody(e: ApiError, ctx: Ctx) {
  return {
    error: {
      code: e.code,
      message: e.message,
      request_id: ctx.request_id,
      retryable: e.retryable,
      ...(e.payment_id ? { payment_id: e.payment_id } : {}),
      ...(e.details !== undefined ? { details: e.details } : {}),
    },
  };
}

export function respond(
  status: number,
  body: unknown,
  ctx: Ctx,
  extra: Record<string, string> = {},
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-request-id": ctx.request_id,
    "cache-control": "no-store",
    ...extra,
  };
  if (ctx.correlation_id) headers["x-correlation-id"] = ctx.correlation_id;
  return new Response(JSON.stringify(body), { status, headers });
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    throw new ApiError(413, "payload_too_large", "Request body exceeds 64 KiB");
  }
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Request body is not valid JSON");
  }
}

export function parseWith<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw new ApiError(400, "validation_error", "Request body failed validation", false, null, {
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}
