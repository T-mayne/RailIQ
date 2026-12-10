import { afterEach, describe, expect, it } from "vitest";
import { signPayload, SIGNATURE_HEADER } from "../../lib/events/signature.ts";
import { BREAKER_V1 } from "../../lib/health/breaker.ts";
import type { PolicyDraft } from "../../lib/policies/policy.ts";
import type { ProviderId } from "../../lib/payments/types.ts";
import { REGION_OF } from "../../lib/estimation/observations.ts";
import {
  credentialWithRoutes,
  get,
  makeHarness,
  NOVA,
  post,
  STATIC_NO_FAILOVER,
  TEST_DATABASE_URL,
  TEST_WEBHOOK_SECRETS,
  type Harness,
  type HarnessOptions,
  type StoreKind,
} from "../fixtures/api.ts";

/** Response bodies are inspected loosely in this test (shape is asserted by the conformance suite). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type JsonBody = Record<string, any>;

/** M6: circuit breakers in routing and provider webhook ingestion, on every store. */
const KINDS: Array<{ kind: StoreKind; enabled: boolean }> = [
  { kind: "memory", enabled: true },
  { kind: "postgres", enabled: Boolean(TEST_DATABASE_URL) },
];
const FAILOVER: PolicyDraft = {
  ...STATIC_NO_FAILOVER,
  strategy: "static_failover",
  retry_budget: 1,
};
const T = (ms: number) => new Date(Date.parse("2026-11-05T10:00:00.000Z") + ms).toISOString();

for (const { kind, enabled } of KINDS) {
  describe.skipIf(!enabled)(`M6 health + webhooks (${kind} store)`, () => {
    let h: Harness;
    afterEach(async () => {
      await h?.close();
    });
    let seq = 0;
    const start = async (o: HarnessOptions = {}) => {
      h = await makeHarness(kind, { policy: FAILOVER, health: true, ...o });
    };
    const pid = () => `pay_m6${kind[0]}${(++seq).toString().padStart(4, "0")}`;
    async function pay(
      id = pid(),
      opts: { idem?: string; order?: string; via?: ProviderId[] } = {},
    ) {
      const cred = credentialWithRoutes(h, opts.via ?? ["psp_a", "psp_b"])!;
      h.nextPaymentId(id);
      const res = await h.handler(
        post(
          "/payments",
          h.key,
          {
            order_id: opts.order ?? `order_${id}`,
            amount_minor: 10_000,
            currency: "USD",
            credential_id: cred.credential_id,
          },
          opts.idem ?? `idem_${id}`,
        ),
      );
      return { id, status: res.status, body: (await res.json()) as JsonBody };
    }
    const scopeOf = (p: ProviderId, via: ProviderId[] = ["psp_a", "psp_b"]) =>
      `acct_nova_${p}|${REGION_OF[credentialWithRoutes(h, via)!.issuer_country]}`;
    const countryOf = (via: ProviderId[] = ["psp_a", "psp_b"]) =>
      credentialWithRoutes(h, via)!.issuer_country;
    const decisions = async (id: string) =>
      (await (await h.handler(get(`/payments/${id}/attempts`, h.key))).json()) as JsonBody;

    // ------------------------------------------------------------------ breakers
    it("outage: A's breaker opens on technical failures, A is excluded with evidence, then probes and ramps back", async () => {
      await start({
        windows: [
          {
            name: "a_down",
            provider: "psp_a",
            start: T(0),
            end: T(10 * 60_000),
            conditions: { outage: true },
          },
        ],
      });
      let aAttempts = 0;
      for (let i = 0; i < 30; i++) {
        const r = await pay();
        aAttempts += (await h.store.listAttempts(NOVA, r.id)).filter(
          (a) => a.processor_id === "psp_a",
        ).length;
        h.clock.advance(500);
      }
      expect(aAttempts).toBe(30); // every first attempt hit A and failed over to B
      const opened = await h.store.listBreakerEvents(10);
      expect(opened.map((e) => `${e.scope}:${e.from}->${e.to}:${e.reason}`)).toContain(
        `${scopeOf("psp_a")}:closed->open:error_threshold`,
      );
      // Now A is not even tried.
      const blocked = await pay();
      expect(blocked.body).toMatchObject({ status: "authorized", processor: "psp_b" });
      const d = await decisions(blocked.id);
      expect(d.data).toHaveLength(1);
      expect(d.routing_decisions[0].excluded).toContainEqual(
        expect.objectContaining({ processor_id: "psp_a", reason: "health_blocked" }),
      );
      expect(d.routing_decisions[0].health.psp_a).toMatchObject({
        allowed: false,
        blocked_by: { state: "open" },
      });
      // Outage ends; after the cooldown A is probed, one request at a time.
      h.clock.set(T(10 * 60_000 + 1));
      for (let i = 0; i < 5; i++) {
        const p = await pay();
        const dd = await decisions(p.id);
        expect(dd.routing_decisions[0]).toMatchObject({
          selected_processor: "psp_a",
          health: { psp_a: { probe: true } },
        });
        h.clock.advance(1_000);
      }
      const closed = (await h.store.listBreakerEvents(20)).map((e) => `${e.from}->${e.to}`);
      expect(closed).toEqual(expect.arrayContaining(["open->half_open", "half_open->closed"]));
      // Ramp: only part of eligible traffic returns to A at first.
      const shares: string[] = [];
      for (let i = 0; i < 40; i++) shares.push((await pay()).body.processor);
      const aShare = shares.filter((p) => p === "psp_a").length / shares.length;
      expect(aShare).toBeGreaterThan(0.05);
      expect(aShare).toBeLessThan(0.6);
    });

    it("issuer-decline storms never open a breaker", async () => {
      await start();
      for (let i = 0; i < 40; i++) {
        const id = pid();
        h.inject(id, "*", { kind: "shared_issuer_decline", reason: "insufficient_funds" });
        await pay(id);
      }
      expect(await h.store.listBreakerEvents(10)).toEqual([]);
      expect(h.health!.snapshot().every((s) => s.state === "closed")).toBe(true);
    });

    it("all routes unhealthy → 503 no_healthy_route, no attempt; the order can be retried after recovery", async () => {
      await start({
        health: { ...BREAKER_V1, min_requests: 4 },
        windows: [
          {
            name: "all_down",
            provider: "*",
            start: T(0),
            end: T(5 * 60_000),
            conditions: { outage: true },
          },
        ],
      });
      for (let i = 0; i < 12; i++) await pay(pid(), { via: ["psp_a", "psp_b", "psp_c"] });
      const blocked = await pay(pid(), {
        via: ["psp_a", "psp_b", "psp_c"],
        order: "order_retry_me",
      });
      expect(blocked.status).toBe(503);
      expect(blocked.body.error).toMatchObject({ code: "no_healthy_route", retryable: true });
      expect(await h.store.listAttempts(NOVA, blocked.id)).toEqual([]);
      h.clock.set(T(5 * 60_000 + 60_000));
      const again = await pay(pid(), {
        via: ["psp_a", "psp_b", "psp_c"],
        order: "order_retry_me",
        idem: "idem_retry_2",
      });
      expect(again.status).toBe(201);
      expect(await h.store.countActualDuplicates(NOVA)).toEqual({
        payments_multi_authorized: 0,
        orders_multi_payment: 0,
      });
    });

    it("an open breaker never blocks capture or verification of existing payments", async () => {
      await start({ health: { ...BREAKER_V1, min_requests: 4 } });
      const first = pid();
      h.inject(first, "psp_a", { kind: "approve" });
      expect((await pay(first)).body.status).toBe("authorized");
      for (let i = 0; i < 6; i++) {
        const id = pid();
        h.inject(id, "psp_a", { kind: "technical_failure" });
        await pay(id);
      }
      expect(h.health!.check("psp_a", countryOf(), "x").allowed).toBe(false);
      const cap = await h.handler(post(`/payments/${first}/capture`, h.key, {}, `cap_${first}`));
      expect(cap.status).toBe(200);
      expect((await cap.json()).status).toBe("captured");
    });

    it("a response slower than the timeout is unknown (never a failure) and counts as a timeout", async () => {
      await start({
        windows: [
          {
            name: "a_slow",
            provider: "psp_a",
            start: T(0),
            end: T(60_000),
            conditions: { latency_multiplier: 200 },
          },
        ],
      });
      const r = await pay();
      expect(r.status).toBe(202);
      expect(r.body.status).toBe("unknown");
      expect(await h.store.listAttempts(NOVA, r.id)).toHaveLength(1); // never failed over
      expect(h.health!.snapshot().find((s) => s.scope === scopeOf("psp_a"))!.window.timeouts).toBe(
        1,
      );
    });

    // ------------------------------------------------------------------ webhooks
    const signed = (
      provider: ProviderId,
      body: object,
      secret = TEST_WEBHOOK_SECRETS[provider],
      ts = h.clock.now().getTime(),
    ) => {
      const raw = JSON.stringify(body);
      return new Request(`http://test/api/v1/webhooks/providers/${provider}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [SIGNATURE_HEADER]: signPayload(raw, secret, ts),
        },
        body: raw,
      });
    };

    it("a webhook resolves a lost response before the queue does; duplicates are applied once", async () => {
      await start();
      const id = pid();
      h.inject(id, "psp_a", { kind: "approved_then_response_lost" });
      expect((await pay(id)).status).toBe(202);
      h.clock.advance(60_000);
      const delivered = await h.deliverWebhooks();
      const auth = delivered.find(
        (d) => JSON.parse(d.envelope.raw_body).merchant_reference === id,
      )!;
      expect(auth).toMatchObject({
        status: 200,
        body: { received: true, duplicate: false, processing_status: "applied" },
      });
      expect((await h.store.getPayment(NOVA, id))!.status).toBe("authorized");
      expect((await h.store.listUnresolved(NOVA))[0]).toMatchObject({
        status: "resolved",
        resolution: "webhook_authorized",
      });
      const events = await h.store.listPaymentEvents(NOVA, id);
      expect(events.at(-1)).toMatchObject({ source: "provider_webhook", new_status: "authorized" });
      // Exact redelivery:
      const again = await h.handler(
        new Request(`http://test/api/v1/webhooks/providers/psp_a`, {
          method: "POST",
          headers: auth.envelope.headers,
          body: auth.envelope.raw_body,
        }),
      );
      expect(await again.json()).toMatchObject({ duplicate: true, processing_status: "applied" });
      expect(
        (await h.store.getProviderEvent("psp_a", auth.envelope.event_id))!.delivery_count,
      ).toBe(2);
      expect((await h.store.listPaymentEvents(NOVA, id)).length).toBe(events.length);
    });

    it("a delayed or stale failure can never overwrite a captured payment", async () => {
      await start();
      const id = pid();
      h.inject(id, "psp_a", { kind: "approve" });
      await pay(id);
      await h.handler(post(`/payments/${id}/capture`, h.key, {}, `cap_${id}`));
      h.clock.advance(120_000);
      await h.deliverWebhooks(); // authorization.succeeded + capture.succeeded arrive late
      const [att] = await h.store.listAttempts(NOVA, id);
      const base = {
        provider_id: "psp_a",
        provider_reference: att!.provider_reference!,
        provider_operation_key: att!.provider_operation_key,
        merchant_reference: id,
        status: "failed",
        raw_code: "internal_processing_error",
        amount_authorized_minor: 0,
        amount_captured_minor: 0,
        amount_refunded_minor: 0,
        currency: "USD",
        created_at: h.clock.now().toISOString(),
      };
      const stale = await h.handler(
        signed("psp_a", {
          ...base,
          event_id: "evt_forged_old",
          type: "authorization.failed",
          sequence: 1,
        }),
      );
      expect(await stale.json()).toMatchObject({ processing_status: "ignored_stale" });
      const contradict = await h.handler(
        signed("psp_a", {
          ...base,
          event_id: "evt_forged_new",
          type: "authorization.failed",
          sequence: 99,
        }),
      );
      expect(await contradict.json()).toMatchObject({ processing_status: "conflict" });
      expect((await h.store.getProviderEvent("psp_a", "evt_forged_new"))!.detail).toMatchObject({
        status_lookup: { status: "captured", definitive: true },
      });
      expect((await h.store.getPayment(NOVA, id))!.status).toBe("captured");
    });

    it("rejects bad signatures, stale timestamps, cross-provider events and unknown providers; never stores their bodies", async () => {
      await start();
      const body = { event_id: "evt_x", provider_id: "psp_a" };
      const tampered = signed("psp_a", body);
      const raw = (await tampered.clone().text()).replace("evt_x", "evt_y");
      const bad = await h.handler(
        new Request(tampered.url, { method: "POST", headers: tampered.headers, body: raw }),
      );
      expect(bad.status).toBe(401);
      const old = await h.handler(
        signed("psp_a", body, undefined, h.clock.now().getTime() - 10 * 60_000),
      );
      expect(old.status).toBe(401);
      const cross = await h.handler(
        signed("psp_b", {
          event_id: "evt_cross",
          provider_id: "psp_a",
          type: "authorization.succeeded",
          provider_reference: "r",
          provider_operation_key: "k",
          merchant_reference: "m",
          status: "authorized",
          raw_code: "ok",
          amount_authorized_minor: 1,
          amount_captured_minor: 0,
          amount_refunded_minor: 0,
          currency: "USD",
          sequence: 1,
          created_at: h.clock.now().toISOString(),
        }),
      );
      expect(cross.status).toBe(401);
      expect((await h.handler(signed("psp_a", body).clone())).status).toBe(400); // valid signature, invalid body
      const unknown = await h.handler(
        new Request("http://test/api/v1/webhooks/providers/psp_z", { method: "POST", body: "{}" }),
      );
      expect(unknown.status).toBe(404);
      expect(await h.store.countWebhookRejections()).toEqual({
        bad_signature: 1,
        timestamp_out_of_tolerance: 1,
        provider_mismatch: 1,
        malformed_payload: 1,
        unknown_provider: 1,
      });
      expect(await h.store.listProviderEvents({ limit: 10 })).toEqual([]);
    });

    it("unmatched events retry with backoff, dead-letter after 5 attempts, and replay re-runs them; applied events are final", async () => {
      await start();
      const orphan = {
        event_id: "evt_orphan",
        provider_id: "psp_b",
        type: "authorization.succeeded",
        provider_reference: "ref_none",
        provider_operation_key: "pay_none:auth:1",
        merchant_reference: "pay_none",
        status: "authorized",
        raw_code: "approved",
        amount_authorized_minor: 100,
        amount_captured_minor: 0,
        amount_refunded_minor: 0,
        currency: "USD",
        sequence: 1,
        created_at: h.clock.now().toISOString(),
      };
      expect(await (await h.handler(signed("psp_b", orphan))).json()).toMatchObject({
        processing_status: "failed",
      });
      for (let i = 0; i < 6; i++) {
        h.clock.advance(5 * 60_000);
        await h.service.processDueEvents();
      }
      expect(await h.store.getProviderEvent("psp_b", "evt_orphan")).toMatchObject({
        processing_status: "dead_lettered",
        processing_attempts: 5,
      });
      expect(await h.service.replayEvent("psp_b", "evt_orphan")).toMatchObject({
        replayed: true,
        processing_status: "failed",
      });
      // An applied event is not re-run.
      const id = pid();
      h.inject(id, "psp_a", { kind: "approved_then_response_lost" });
      await pay(id);
      h.clock.advance(60_000);
      const [d] = (await h.deliverWebhooks()).filter(
        (x) => JSON.parse(x.envelope.raw_body).merchant_reference === id,
      );
      expect(await h.service.replayEvent("psp_a", d!.envelope.event_id)).toMatchObject({
        replayed: false,
        reason: "already_final",
      });
    });

    it("tick() processes due events, runs recovery and persists per-minute health windows", async () => {
      await start();
      for (let i = 0; i < 3; i++) await pay();
      h.clock.advance(61_000);
      const t = await h.service.tick();
      expect(t.health_windows).toBeGreaterThan(0);
      expect(t.recovery).toMatchObject({ expired_operations: 0 });
    });
  });
}
