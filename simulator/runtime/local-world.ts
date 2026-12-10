import type { Clock } from "../../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import type { ProviderId } from "../../lib/payments/types.ts";
import { NOVACOMMERCE_WORLD_CURRENT } from "../config/world.ts";
import { generatePopulation, type Population } from "../generators/population.ts";
import { HiddenWorld } from "../hidden/world.ts";
import { SimulatedProcessor } from "../processor-behaviors/simulated-processor.ts";
import { SCENARIOS } from "../scenarios/library.ts";
import type {
  ConditionWindow,
  Injection,
  ProviderConditions,
  Scenario,
} from "../scenarios/scenario.ts";
import { EventDeliveryChannel, type DeliveryEnvelope } from "../events/delivery.ts";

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
  /** Start a condition window now for `durationMs` (outage, degradation, latency...). */
  startWindow(
    provider: ProviderId | "*",
    conditions: ProviderConditions,
    durationMs: number,
    name: string,
  ): ConditionWindow;
  /** End every active window now. */
  clearWindows(): number;
  /** M7b: inject into ONE payment's first authorization (whichever processor is chosen). */
  bindPaymentInjection(paymentId: string, injection: Injection): void;
  activeWindows(): ConditionWindow[];
  /** M8 experiment runner only (ADR-041): a resubmission shares the original's issuer state. */
  linkResubmission(newPaymentId: string, originalPaymentId: string): void;
  /** Webhook deliveries due now (delays, duplicates, reordering as configured). */
  deliverDue(): DeliveryEnvelope[];
}

export function localSimulation(
  clock: Clock,
  webhookSecrets: Partial<Record<ProviderId, string>> = {},
  base: Scenario = SCENARIOS.normal,
): LocalSimulation {
  const scenario: Scenario = {
    ...base,
    injections: {},
    windows: (base.windows ?? []).map((w) => ({ ...w })),
  };
  const world = new HiddenWorld(scenario, LOCAL_WORLD.fx, localWorldPopulation().credentials);
  const faults: Array<{ provider: ProviderId | "*"; injection: Injection }> = [];
  const paymentFaults = new Map<string, Injection>();
  const processors = {
    psp_a: new SimulatedProcessor({ providerId: "psp_a", world, clock }),
    psp_b: new SimulatedProcessor({ providerId: "psp_b", world, clock }),
    psp_c: new SimulatedProcessor({ providerId: "psp_c", world, clock }),
  } satisfies Record<ProviderId, SimulatedProcessor>;
  for (const [id, proc] of Object.entries(processors) as Array<[ProviderId, SimulatedProcessor]>) {
    const original = proc.authorize.bind(proc);
    proc.authorize = (request) => {
      const bound = request.authentication
        ? undefined
        : paymentFaults.get(request.merchant_reference);
      if (bound) {
        paymentFaults.delete(request.merchant_reference);
        scenario.injections![request.merchant_reference] = { [id]: bound };
        return original(request);
      }
      const i = faults.findIndex((f) => f.provider === id || f.provider === "*");
      if (i >= 0 && !request.authentication) {
        const [f] = faults.splice(i, 1);
        scenario.injections![request.merchant_reference] = { [id]: f!.injection };
      }
      return original(request);
    };
  }
  const channels = (Object.keys(processors) as ProviderId[])
    .filter((id) => webhookSecrets[id])
    .map((id) => new EventDeliveryChannel(processors[id], scenario, clock, webhookSecrets[id]!));
  const nowIso = () => clock.now().toISOString();
  return {
    processors,
    startWindow: (provider, conditions, durationMs, name) => {
      const w: ConditionWindow = {
        name,
        provider,
        start: nowIso(),
        end: new Date(clock.now().getTime() + durationMs).toISOString(),
        conditions,
      };
      scenario.windows!.push(w);
      return w;
    },
    clearWindows: () => {
      const now = nowIso();
      let n = 0;
      for (const w of scenario.windows!)
        if (w.end > now) {
          w.end = now;
          n++;
        }
      return n;
    },
    activeWindows: () => scenario.windows!.filter((w) => w.start <= nowIso() && w.end > nowIso()),
    deliverDue: () =>
      channels
        .flatMap((c) => c.deliverDue())
        .sort((a, b) => a.deliver_at.localeCompare(b.deliver_at)),
    armFault: (provider, injection) => faults.push({ provider, injection }),
    bindPaymentInjection: (paymentId, injection) => paymentFaults.set(paymentId, injection),
    pendingFaults: () => faults.length,
    linkResubmission: (newId, originalId) => world.linkResubmission(newId, originalId),
    completeAuthentication: (p, id, succeed) => processors[p].completeAuthentication(id, succeed),
  };
}
