import type { Clock } from "../../lib/clock.ts";
import { SIGNATURE_HEADER, signPayload } from "../../lib/events/signature.ts";
import { rngFor } from "../../lib/random/seeded.ts";
import type { ProviderId } from "../../lib/payments/types.ts";
import type {
  ProviderEvent,
  SimulatedProcessor,
} from "../processor-behaviors/simulated-processor.ts";
import { resolveConditions, type Scenario } from "../scenarios/scenario.ts";

/**
 * Simulated webhook delivery (spec §06, §14).
 *
 * Takes events from a provider's outbox and delivers them like a real webhook system:
 * signed over the raw body, after a random delay, sometimes more than once (at-least-once),
 * therefore sometimes out of order, and — under disruption scenarios — sometimes never.
 * All randomness is keyed by event_id, so delivery is reproducible.
 *
 * RailIQ-side ingestion (dedupe, stale-event protection, state application) is milestone M6.
 */

export interface DeliveryEnvelope {
  delivery_id: string;
  provider_id: ProviderId;
  event_id: string;
  /** 1 for the first delivery of an event, 2+ for duplicates. */
  attempt: number;
  deliver_at: string;
  headers: Record<string, string>;
  raw_body: string;
}

export interface DeliveryBehavior {
  median_delay_ms: number;
  delay_sigma: number;
  duplicate_rate: number;
  /** Extra delay before a duplicate copy, as a multiple of the first delay (uniform). */
  duplicate_extra_delay: [number, number];
  drop_rate: number;
}

export const DEFAULT_DELIVERY_BEHAVIOR: DeliveryBehavior = {
  median_delay_ms: 1_500,
  delay_sigma: 0.8,
  duplicate_rate: 0.03,
  duplicate_extra_delay: [0.5, 6],
  drop_rate: 0,
};

export interface DeliveryStats {
  events_seen: number;
  events_dropped: number;
  deliveries_scheduled: number;
  deliveries_made: number;
  duplicate_deliveries: number;
}

export class EventDeliveryChannel {
  private cursor = 0;
  private readonly pending: DeliveryEnvelope[] = [];
  private readonly stats: DeliveryStats = {
    events_seen: 0,
    events_dropped: 0,
    deliveries_scheduled: 0,
    deliveries_made: 0,
    duplicate_deliveries: 0,
  };

  constructor(
    private readonly processor: SimulatedProcessor,
    private readonly scenario: Scenario,
    private readonly clock: Clock,
    /** Synthetic signing secret shared with RailIQ's webhook config. Not a real credential. */
    private readonly signingSecret: string,
    private readonly behavior: DeliveryBehavior = DEFAULT_DELIVERY_BEHAVIOR,
  ) {}

  /** Pull new outbox events and schedule their deliveries. */
  schedule(): void {
    const events = this.processor.events();
    for (const event of events.slice(this.cursor)) this.scheduleEvent(event);
    this.cursor = events.length;
  }

  /** Return (and remove) deliveries due at or before now, in delivery-time order. */
  deliverDue(now: Date = this.clock.now()): DeliveryEnvelope[] {
    this.schedule();
    const t = now.getTime();
    const due = this.pending
      .filter((d) => new Date(d.deliver_at).getTime() <= t)
      .sort(
        (a, b) =>
          a.deliver_at.localeCompare(b.deliver_at) || a.delivery_id.localeCompare(b.delivery_id),
      );
    for (const d of due) this.pending.splice(this.pending.indexOf(d), 1);
    this.stats.deliveries_made += due.length;
    this.stats.duplicate_deliveries += due.filter((d) => d.attempt > 1).length;
    return due;
  }

  pendingCount(): number {
    return this.pending.length;
  }

  getStats(): DeliveryStats {
    return { ...this.stats };
  }

  private scheduleEvent(event: ProviderEvent): void {
    this.stats.events_seen += 1;
    const created = new Date(event.created_at);
    const c = resolveConditions(this.scenario, event.provider_id, created);
    const b = this.behavior;
    const rng = rngFor(this.scenario.seed, "event_delivery", event.event_id);

    if (rng.chance(Math.max(b.drop_rate, c.event_drop_rate ?? 0))) {
      this.stats.events_dropped += 1;
      return;
    }
    const multiplier = c.event_delay_multiplier ?? 1;
    const firstDelay = b.median_delay_ms * Math.exp(b.delay_sigma * rng.normal()) * multiplier;
    const deliveries = [Math.round(firstDelay)];
    if (rng.chance(Math.max(b.duplicate_rate, c.event_duplicate_rate ?? 0))) {
      const [lo, hi] = b.duplicate_extra_delay;
      deliveries.push(Math.round(firstDelay * (1 + lo + rng.next() * (hi - lo))));
    }

    const rawBody = JSON.stringify(event);
    deliveries.forEach((delay, i) => {
      const deliverAt = created.getTime() + delay;
      this.pending.push({
        delivery_id: `${event.event_id}_d${i + 1}`,
        provider_id: event.provider_id,
        event_id: event.event_id,
        attempt: i + 1,
        deliver_at: new Date(deliverAt).toISOString(),
        headers: {
          "content-type": "application/json",
          "x-railiq-sim-event-id": event.event_id,
          [SIGNATURE_HEADER]: signPayload(rawBody, this.signingSecret, deliverAt),
        },
        raw_body: rawBody,
      });
      this.stats.deliveries_scheduled += 1;
    });
  }
}
