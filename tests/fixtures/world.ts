import { VirtualClock } from "../../lib/clock.ts";
import { NOVACOMMERCE_V1, SYNTHETIC_FX_V1 } from "../../lib/config/merchant.ts";
import type { AuthorizationRequest } from "../../lib/processors/contract.ts";
import type { PaymentRequest, SyntheticCredential } from "../../lib/payments/types.ts";
import { NOVACOMMERCE_WORLD_CURRENT } from "../../simulator/config/world.ts";
import { generatePopulation, type Population } from "../../simulator/generators/population.ts";
import { HiddenWorld } from "../../simulator/hidden/world.ts";
import { SimulatedProcessor } from "../../simulator/processor-behaviors/simulated-processor.ts";
import type { Scenario } from "../../simulator/scenarios/scenario.ts";
import type { ProviderId } from "../../lib/payments/types.ts";
import { PROVIDER_BEHAVIOR_V1 } from "../../simulator/hidden/behavior.ts";

let cached: Population | undefined;

/** A small, seeded population shared by tests (2,000 requests). */
export function smallPopulation(): Population {
  cached ??= generatePopulation({
    seed: 42,
    world: NOVACOMMERCE_WORLD_CURRENT,
    merchant: NOVACOMMERCE_V1,
    fx: SYNTHETIC_FX_V1,
    requestCount: 2_000,
  });
  return cached;
}

export function makeProcessor(
  scenario: Partial<Scenario> = {},
  providerId: ProviderId = "psp_a",
  clock = new VirtualClock(),
) {
  const pop = smallPopulation();
  const world = new HiddenWorld(
    { scenario_id: "test", version: "test.v1", seed: 42, ...scenario },
    SYNTHETIC_FX_V1,
    pop.credentials,
  );
  const processor = new SimulatedProcessor({ providerId, world, clock });
  return { processor, world, clock, pop };
}

export function credentialFor(pop: Population, payment: PaymentRequest): SyntheticCredential {
  const c = pop.credentials.find((x) => x.credential_id === payment.credential_id);
  if (!c) throw new Error("fixture: credential missing");
  return c;
}

/** First payment whose credential/currency psp_a can serve (network/vault token, active, supported currency). */
export function servablePayment(pop: Population, offset = 0, provider: ProviderId = "psp_a") {
  const behavior = PROVIDER_BEHAVIOR_V1[provider];
  const list = pop.requests.filter((p) => {
    const c = credentialFor(pop, p);
    return (
      c.status === "active" &&
      c.compatible_providers.includes(provider) &&
      behavior.supported_currencies.includes(p.currency) &&
      behavior.supported_networks.includes(c.card_network)
    );
  });
  const payment = list[offset];
  if (!payment) throw new Error("fixture: no servable payment");
  return payment;
}

export function authRequestFor(
  pop: Population,
  payment: PaymentRequest,
  overrides: Partial<AuthorizationRequest> = {},
  provider: ProviderId = "psp_a",
): AuthorizationRequest {
  const c = credentialFor(pop, payment);
  return {
    provider_operation_key: `${provider}:${payment.payment_id}:auth:1`,
    merchant_reference: payment.payment_id,
    attempt_id: `att_${payment.payment_id.slice(4)}_1`,
    amount_minor: payment.amount_minor,
    currency: payment.currency,
    credential: {
      credential_id: c.credential_id,
      token_type: c.token_type,
      token_provider: c.token_provider,
      card_network: c.card_network,
      issuer_country: c.issuer_country,
      funding_type: c.funding_type,
    },
    capture_method: "manual",
    ...overrides,
  };
}
