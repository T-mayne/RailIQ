import { getApiHandler } from "../../../../server/runtime.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every /api/v1/* request is handled by the framework-agnostic handler in lib/api. */
function handle(req: Request): Promise<Response> {
  return getApiHandler()(req);
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
