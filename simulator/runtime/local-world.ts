import type { Clock } from "../../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import type { ProviderId } from "../../lib/payments/types.ts";
import { NOVACOMMERCE_WORLD_CURRENT } from "../config/world.ts";
import { generatePopulation, type Population } from "../generators/population.ts";
import { HiddenWorld } from "../hidden/world.ts";
import { SimulatedProcessor } from "../processor-behaviors/simulated-processor.ts";
import { SCENARIOS } from "../scenarios/library.ts";

/**
 * The single definition of the local synthetic world shared by `npm run db:seed` (which writes
 * its customers and credentials to Postgres) and the Next.js server (which instantiates the
 * simulated providers over the same credentials). Changing anything here requires a re-seed.
 */
export const LOCAL_WORLD = {
  seed: 42,
  world: NOVACOMMERCE_WORLD_CURRENT,
  merchant: NOVACOMMERCE_V1,
  fx: SYNTHETIC_FX_V1,
} as const;

let cached: Population | undefined;

export function localWorldPopulation(): Population {
  cached ??= generatePopulation({ ...LOCAL_WORLD });
  return cached;
}

export function localProcessors(clock: Clock): Record<ProviderId, SimulatedProcessor> {
  const world = new HiddenWorld(
    SCENARIOS.normal,
    LOCAL_WORLD.fx,
    localWorldPopulation().credentials,
  );
  return {
    psp_a: new SimulatedProcessor({ providerId: "psp_a", world, clock }),
    psp_b: new SimulatedProcessor({ providerId: "psp_b", world, clock }),
    psp_c: new SimulatedProcessor({ providerId: "psp_c", world, clock }),
  };
}
