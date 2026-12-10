import type { Clock } from "../../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import type { ProviderId } from "../../lib/payments/types.ts";
import { NOVACOMMERCE_WORLD_CURRENT } from "../config/world.ts";
import { generatePopulation, type Population } from "../generators/population.ts";
import { HiddenWorld } from "../hidden/world.ts";
import { SimulatedProcessor } from "../processor-behaviors/simulated-processor.ts";
import { SCENARIOS } from "../scenarios/library.ts";
import type { Injection, Scenario } from "../scenarios/scenario.ts";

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

/**
 * Local simulation with a control surface for demos and the live smoke test (M5).
 * SIMULATION ONLY. `armFault` makes the NEXT authorization sent to `provider` (or any
 * provider for "*") behave as `injection`, e.g. a technical failure or a lost response.
 * RailIQ never sees this: it only observes the provider's responses.
 */
export interface LocalSimulation {
  processors: Record<ProviderId, SimulatedProcessor>;
  armFault(provider: ProviderId | "*", injection: Injection): void;
  pendingFaults(): number;
  completeAuthentication(
    provider: ProviderId,
    authenticationId: string,
    succeed?: boolean,
  ): "succeeded" | "failed";
}

export function localSimulation(clock: Clock): LocalSimulation {
  const scenario: Scenario = { ...SCENARIOS.normal, injections: {} };
  const world = new HiddenWorld(scenario, LOCAL_WORLD.fx, localWorldPopulation().credentials);
  const faults: Array<{ provider: ProviderId | "*"; injection: Injection }> = [];
  const processors = {
    psp_a: new SimulatedProcessor({ providerId: "psp_a", world, clock }),
    psp_b: new SimulatedProcessor({ providerId: "psp_b", world, clock }),
    psp_c: new SimulatedProcessor({ providerId: "psp_c", world, clock }),
  } satisfies Record<ProviderId, SimulatedProcessor>;
  for (const [id, proc] of Object.entries(processors) as Array<[ProviderId, SimulatedProcessor]>) {
    const original = proc.authorize.bind(proc);
    proc.authorize = (request) => {
      const i = faults.findIndex((f) => f.provider === id || f.provider === "*");
      if (i >= 0 && !request.authentication) {
        const [f] = faults.splice(i, 1);
        scenario.injections![request.merchant_reference] = { [id]: f!.injection };
      }
      return original(request);
    };
  }
  return {
    processors,
    armFault: (provider, injection) => faults.push({ provider, injection }),
    pendingFaults: () => faults.length,
    completeAuthentication: (p, id, succeed) => processors[p].completeAuthentication(id, succeed),
  };
}
