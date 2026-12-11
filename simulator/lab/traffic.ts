/**
 * Shared synthetic-traffic driver (M7 populate, M8 experiments): submits population requests
 * through the REAL payment service in time order on a virtual clock, delivers simulated webhooks
 * and runs the service's scheduler every 10 s of virtual time, completes customer authentication
 * and captures a share of authorized payments. All follow-up randomness is keyed by request id
 * (never by call order), so the same request gets the same follow-up decisions in every run.
 */
import type { createPaymentService } from "../../lib/api/payments-api.ts";
import type { VirtualClock } from "../../lib/clock.ts";
import { rngFor } from "../../lib/random/seeded.ts";
import type { PaymentStore, Scope } from "../../lib/store/types.ts";
import type { generatePopulation } from "../generators/population.ts";
import type { LocalSimulation } from "../runtime/local-world.ts";

export type PaymentService = ReturnType<typeof createPaymentService>;
export type PopulationRequest = ReturnType<typeof generatePopulation>["requests"][number];
export type Call = (method: string, path: string, body: unknown, idem: string) => Promise<Response>;

export interface TrafficOptions {
  service: PaymentService;
  sim: LocalSimulation;
  clock: VirtualClock;
  store: PaymentStore;
  scope: Scope;
  apiKey: string;
  /** Sorted by created_at. */
  requests: PopulationRequest[];
  seed: number;
  capture_share: number;
  authentication_completion: number;
  /** rngFor label for follow-up decisions (populate keeps its original label). */
  followupLabel: string;
  /** Called once per request after authentication/capture follow-ups (experiments: naive resubmission). */
  afterPayment?: (r: PopulationRequest, paymentId: string, call: Call) => Promise<void>;
  log?: (msg: string) => void;
  /** Cooperative cancellation (M8b jobs): checked before every request. */
  signal?: AbortSignal;
  /** Yield to the event loop every N requests (server jobs; in-memory runs never yield otherwise). */
  yieldEvery?: number;
}

const PUMP_MS = 10_000;

export async function driveTraffic(o: TrafficOptions) {
  const call: Call = (method, path, body, idem) =>
    o.service.handle(
      new Request(`http://traffic/api/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${o.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": idem,
        },
        body: JSON.stringify(body),
      }),
    );
  const pump = async () => {
    for (const env of o.sim.deliverDue())
      await o.service.handle(
        new Request(`http://traffic/api/v1/webhooks/providers/${env.provider_id}`, {
          method: "POST",
          headers: env.headers,
          body: env.raw_body,
        }),
      );
    await o.service.tick();
  };

  const http: Record<string, number> = {};
  let nextPump = Date.parse(o.clock.now().toISOString()) + PUMP_MS;
  let done = 0;
  let sinceYield = 0;
  for (const r of o.requests) {
    if (o.signal?.aborted) throw new Error("cancelled");
    if (o.yieldEvery && ++sinceYield >= o.yieldEvery) {
      sinceYield = 0;
      await new Promise((resolve) => setImmediate(resolve));
    }
    while (nextPump <= Date.parse(r.created_at)) {
      o.clock.advanceTo(new Date(nextPump).toISOString());
      await pump();
      nextPump += PUMP_MS;
    }
    o.clock.advanceTo(r.created_at);
    const res = await call(
      "POST",
      "/payments",
      {
        order_id: `order_${r.payment_id}`,
        amount_minor: r.amount_minor,
        currency: r.currency,
        credential_id: r.credential_id,
      },
      `idem_${r.payment_id}`,
    );
    http[res.status] = (http[res.status] ?? 0) + 1;
    const body = (await res.json()) as { id?: string; status?: string };
    const rng = rngFor(o.seed, o.followupLabel, r.payment_id);
    if (body.status === "requires_action" && rng.chance(o.authentication_completion)) {
      const ok = rng.chance(0.85);
      await call(
        "POST",
        `/payments/${body.id}/authentication`,
        { simulated_result: ok ? "succeeded" : "failed" },
        `auth_${r.payment_id}`,
      );
    }
    const now = await o.store.getPayment(o.scope, r.payment_id);
    if (now?.status === "authorized" && rng.chance(o.capture_share)) {
      await call("POST", `/payments/${r.payment_id}/capture`, {}, `cap_${r.payment_id}`);
    }
    if (o.afterPayment) await o.afterPayment(r, r.payment_id, call);
    if (++done % 2_000 === 0) o.log?.(`${done}/${o.requests.length} payments`);
  }
  // Drain: 30 virtual minutes of webhooks, scheduler and recovery after the last request.
  for (let i = 0; i < 180; i++) {
    o.clock.advance(PUMP_MS);
    await pump();
  }
  return { http, finished_at: o.clock.now().toISOString() };
}
