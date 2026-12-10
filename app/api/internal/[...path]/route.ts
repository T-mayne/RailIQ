import { handleInternal } from "../../../../server/runtime.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Simulation-only internal endpoints (admin token). See server/runtime.ts. */
export { handleInternal as POST };
