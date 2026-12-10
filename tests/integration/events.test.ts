import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../lib/clock.ts";
import { signPayload, SIGNATURE_HEADER, verifySignature } from "../../lib/events/signature.ts";
import { EventDeliveryChannel } from "../../simulator/events/delivery.ts";
import type { ProviderEvent } from "../../simulator/processor-behaviors/simulated-processor.ts";
import { SCENARIOS } from "../../simulator/scenarios/library.ts";
import type { Scenario } from "../../simulator/scenarios/scenario.ts";
import {
  authRequestFor,
  makeProcessor,
  servablePayment,
  smallPopulation,
} from "../fixtures/world.ts";

const SECRET = "whsec_sim_test_only_not_a_real_secret";

describe("webhook signature scheme", () => {
  const body = JSON.stringify({ event_id: "evt_1", type: "authorization.succeeded" });
  const t = Date.parse("2026-11-01T00:00:00Z");

  it("verifies a correctly signed raw body", () => {
    expect(verifySignature(body, signPayload(body, SECRET, t), SECRET, t + 1000)).toEqual({
      valid: true,
      timestamp_ms: t,
    });
  });

  it("rejects a tampered body, wrong secret, malformed header and stale timestamp", () => {
    const header = signPayload(body, SECRET, t);
    expect(verifySignature(body.replace("succeeded", "failed"), header, SECRET, t)).toMatchObject({
      valid: false,
      reason: "bad_signature",
    });
    expect(verifySignature(body, header, "whsec_sim_other", t)).toMatchObject({
      reason: "bad_signature",
    });
    expect(verifySignature(body, "v1=abc", SECRET, t)).toMatchObject({
      reason: "malformed_header",
    });
    expect(verifySignature(body, undefined, SECRET, t)).toMatchObject({
      reason: "malformed_header",
    });
    expect(verifySignature(body, header, SECRET, t + 10 * 60_000)).toMatchObject({
      reason: "timestamp_out_of_tolerance",
    });
  });

  it("re-serializing the body breaks verification (must verify raw bytes)", () => {
    const header = signPayload(body, SECRET, t);
    const reserialized = JSON.stringify(JSON.parse(body), null, 2);
    expect(verifySignature(reserialized, header, SECRET, t).valid).toBe(false);
  });
});

/** Authorize + capture a batch on psp_a and collect delivered envelopes. */
async function runBatch(scenario: Scenario, n = 150) {
  const pop = smallPopulation();
  const clock = new VirtualClock("2026-11-05T10:00:00.000Z");
  const payments = Array.from({ length: n }, (_, i) => servablePayment(pop, i));
  const { processor } = makeProcessor(
    {
      ...scenario,
      injections: Object.fromEntries(
        payments.map((p) => [p.payment_id, { psp_a: { kind: "approve" } }]),
      ),
    },
    "psp_a",
    clock,
  );
  const channel = new EventDeliveryChannel(processor, { ...scenario }, clock, SECRET);
  for (const p of payments) {
    const req = authRequestFor(pop, p);
    const r = await processor.authorize(req);
    if (r.outcome === "authorized") {
      await processor.capture({
        provider_operation_key: `${req.provider_operation_key}:cap`,
        provider_reference: r.provider_reference,
        amount_minor: p.amount_minor,
      });
    }
    channel.schedule();
  }
  const far = new Date(clock.now().getTime() + 24 * 3_600_000);
  const delivered = channel.deliverDue(far);
  return { processor, channel, delivered, events: processor.events() };
}

describe("simulated webhook delivery", () => {
  it("events carry a status snapshot and a per-payment sequence", async () => {
    const { events } = await runBatch(SCENARIOS.normal, 5);
    const first = events.filter((e) => e.provider_reference === events[0]!.provider_reference);
    expect(first.map((e) => [e.type, e.status, e.sequence])).toEqual([
      ["authorization.succeeded", "authorized", 1],
      ["capture.succeeded", "captured", 2],
    ]);
  });

  it("every delivery is signed over its raw body and verifies at delivery time", async () => {
    const { delivered } = await runBatch(SCENARIOS.normal);
    expect(delivered.length).toBeGreaterThan(0);
    for (const d of delivered) {
      const v = verifySignature(
        d.raw_body,
        d.headers[SIGNATURE_HEADER],
        SECRET,
        Date.parse(d.deliver_at),
      );
      expect(v.valid).toBe(true);
    }
  });

  it("normal scenario: at-least-once — every event arrives, some twice, and some out of order", async () => {
    const { delivered, events } = await runBatch(SCENARIOS.normal);
    const ids = new Set(delivered.map((d) => d.event_id));
    expect(ids.size).toBe(events.length);
    const dupes = delivered.filter((d) => d.attempt > 1);
    expect(dupes.length).toBeGreaterThan(0);
    for (const d of dupes) {
      const original = delivered.find((x) => x.event_id === d.event_id && x.attempt === 1)!;
      expect(d.raw_body).toBe(original.raw_body); // same event, same payload
    }
    // Out of order: a capture event delivered before its authorization event.
    const seen = new Map<string, number>();
    let reordered = 0;
    for (const d of delivered.filter((x) => x.attempt === 1)) {
      const e = JSON.parse(d.raw_body) as ProviderEvent;
      const prev = seen.get(e.provider_reference) ?? 0;
      if (e.sequence < prev) reordered++;
      seen.set(e.provider_reference, Math.max(prev, e.sequence));
    }
    expect(reordered).toBeGreaterThan(0);
  });

  it("disruption scenario drops some events (status polling must cover them) and duplicates more", async () => {
    const normal = await runBatch(SCENARIOS.normal);
    const disrupted = await runBatch(SCENARIOS.event_delivery_disruption);
    const s = disrupted.channel.getStats();
    expect(s.events_dropped).toBeGreaterThan(0);
    expect(s.duplicate_deliveries).toBeGreaterThan(normal.channel.getStats().duplicate_deliveries);
    // Dropped events never arrive, but the provider state they describe is still queryable.
    const deliveredIds = new Set(disrupted.delivered.map((d) => d.event_id));
    const missing = disrupted.events.find((e) => !deliveredIds.has(e.event_id))!;
    const status = await disrupted.processor.getPaymentStatus(missing.provider_reference);
    expect(status).toMatchObject({ found: true, definitive: true });
  });

  it("deliveries are only released when due", async () => {
    const pop = smallPopulation();
    const clock = new VirtualClock("2026-11-05T10:00:00.000Z");
    const p = servablePayment(pop, 0);
    const { processor } = makeProcessor(
      { injections: { [p.payment_id]: { psp_a: { kind: "approve" } } } },
      "psp_a",
      clock,
    );
    const channel = new EventDeliveryChannel(processor, SCENARIOS.normal, clock, SECRET);
    await processor.authorize(authRequestFor(pop, p));
    expect(channel.deliverDue(clock.now())).toEqual([]);
    expect(channel.pendingCount()).toBe(1);
    expect(channel.deliverDue(new Date(clock.now().getTime() + 3_600_000))).toHaveLength(1);
  });

  it("delivery schedule is reproducible", async () => {
    const a = await runBatch(SCENARIOS.event_delivery_disruption, 60);
    const b = await runBatch(SCENARIOS.event_delivery_disruption, 60);
    expect(a.delivered.map((d) => `${d.delivery_id}@${d.deliver_at}`)).toEqual(
      b.delivered.map((d) => `${d.delivery_id}@${d.deliver_at}`),
    );
  });
});
