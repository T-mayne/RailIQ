import "server-only";
import { createApiHandler } from "../lib/api/payments-api.ts";
import { systemClock } from "../lib/clock.ts";
import { loadServerEnv } from "../lib/config/env.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../lib/config/merchant.ts";
import { CAPABILITY_REGISTRY_V1 } from "../lib/eligibility/registry.ts";
import { PRICING_BOOK_V1 } from "../lib/pricing/agreements.ts";
import { PostgresPaymentStore } from "../lib/store/postgres.ts";
import { localProcessors } from "../simulator/runtime/local-world.ts";
import { loadApprovalModel } from "./model.ts";

/**
 * Composition root for the Next.js server: the only place where RailIQ (lib/) and the
 * simulated providers (simulator/) are wired together at runtime. Server-only.
 */
type Handler = (req: Request) => Promise<Response>;
let handler: Handler | undefined;

export function getApiHandler(): Handler {
  if (handler) return handler;
  const env = loadServerEnv();
  if (!env.DATABASE_URL) {
    return async () =>
      new Response(
        JSON.stringify({
          error: {
            code: "database_not_configured",
            message: "Set DATABASE_URL in .env.local (see README: local database)",
            retryable: false,
          },
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      );
  }
  handler = createApiHandler({
    store: PostgresPaymentStore.connect(env.DATABASE_URL),
    processors: localProcessors(systemClock),
    registry: CAPABILITY_REGISTRY_V1,
    pricing: PRICING_BOOK_V1,
    fx: SYNTHETIC_FX_V1,
    model: loadApprovalModel(),
    preferenceFor: () => NOVACOMMERCE_V1.processor_preference,
    marginBpsFor: () => NOVACOMMERCE_V1.contribution_margin_bps,
    clock: systemClock,
  });
  return handler;
}
