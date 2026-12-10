import { z } from "zod";

/**
 * Server environment, validated once at startup (spec SET-02). Nothing here is required for
 * tests or the CLI demos. The Next.js server needs DATABASE_URL (local Postgres only in M3);
 * without it every API call returns 503 database_not_configured.
 */
const EnvSchema = z.object({
  RAILIQ_ENVIRONMENT: z.enum(["simulation"]).default("simulation"),
  /** Local Supabase Postgres, e.g. postgresql://postgres:postgres@127.0.0.1:54322/postgres */
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, "must be a postgres:// URL")
    .refine((u) => isLocalHost(u), "M3 only connects to a local database")
    .optional(),
});
export type ServerEnv = z.infer<typeof EnvSchema>;

function isLocalHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

export function loadServerEnv(source: Record<string, string | undefined> = process.env): ServerEnv {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    // Never echo values (they may be secrets); report only which keys failed.
    const keys = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))];
    throw new Error(`Invalid server environment: ${keys.join(", ")}`);
  }
  return parsed.data;
}
