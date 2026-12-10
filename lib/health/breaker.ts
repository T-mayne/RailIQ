import { rngFor } from "../random/seeded.ts";

/**
 * Circuit breaker for one health scope (spec §14 step 15, ADR-031). Pure and clock-free: every
 * method takes the current time in ms, so live traffic (wall clock) and simulations (virtual
 * clock) behave identically.
 *
 *   closed     normal traffic; opens when a full-enough window crosses the error threshold
 *   open       no new traffic until the cooldown elapses
 *   half_open  at most `probe_concurrency` probe requests; `probes_to_close` consecutive
 *              healthy probes close it, one failed probe reopens it with a doubled cooldown
 *   closed (ramping) traffic returns gradually by `ramp_steps`; a failure during the ramp reopens
 *
 * "Failure" means a technical failure or a timeout. Issuer declines, capability rejections and
 * customer-action results are healthy responses: the provider answered.
 */
export interface BreakerConfig {
  version: string;
  window_ms: number;
  bucket_ms: number;
  min_requests: number;
  /** Error-rate threshold in parts per million (50,000 = 5%). Opens at >= threshold. */
  error_threshold_ppm: number;
  cooldown_ms: number;
  max_cooldown_ms: number;
  probes_to_close: number;
  probe_concurrency: number;
  /** A probe that never reports back frees its slot after this long. */
  probe_expiry_ms: number;
  /** Fractions of eligible traffic admitted while ramping back, one step per `ramp_step_ms`. */
  ramp_steps: number[];
  ramp_step_ms: number;
}

export const BREAKER_V1: BreakerConfig = {
  version: "breaker.v1",
  window_ms: 60_000,
  bucket_ms: 5_000,
  min_requests: 30,
  error_threshold_ppm: 50_000,
  cooldown_ms: 30_000,
  max_cooldown_ms: 240_000,
  probes_to_close: 5,
  probe_concurrency: 1,
  probe_expiry_ms: 20_000,
  ramp_steps: [0.25, 0.5, 1],
  ramp_step_ms: 60_000,
};

export type BreakerState = "closed" | "open" | "half_open";
export type Outcome = "success" | "technical" | "timeout" | "issuer_decline" | "other";
export const isFailure = (o: Outcome) => o === "technical" || o === "timeout";

export interface WindowCounts {
  requests: number;
  failures: number;
  technical: number;
  timeouts: number;
  issuer_declines: number;
}

export interface Transition {
  from: BreakerState;
  to: BreakerState;
  at_ms: number;
  reason:
    "error_threshold" | "cooldown_elapsed" | "probe_failed" | "probes_succeeded" | "ramp_failure";
  window: WindowCounts;
  cooldown_ms: number;
}

export type Admission =
  | { allowed: true; probe: boolean; ramp_fraction: number | null }
  | {
      allowed: false;
      reason: "breaker_open" | "probe_in_flight" | "ramp_hold";
      ramp_fraction: number | null;
    };

interface Bucket {
  start: number;
  c: WindowCounts;
}
const zero = (): WindowCounts => ({
  requests: 0,
  failures: 0,
  technical: 0,
  timeouts: 0,
  issuer_declines: 0,
});

export class CircuitBreaker {
  state: BreakerState = "closed";
  private buckets: Bucket[] = [];
  private openedAt = 0;
  private cooldown: number;
  private probeSuccesses = 0;
  private probes: number[] = []; // start times of in-flight probes
  private rampStart: number | null = null;

  /**
   * @param canOpen optional veto on threshold-opening (used by the account-wide scope: it opens
   * only when failures span at least two regions, so a regional incident blocks only its region).
   */
  constructor(
    readonly config: BreakerConfig = BREAKER_V1,
    private readonly canOpen?: (now: number) => boolean,
  ) {
    this.cooldown = config.cooldown_ms;
  }

  /** Advance time-based transitions (open -> half_open; ramp completion). */
  tick(now: number): Transition | null {
    if (this.state === "open" && now - this.openedAt >= this.cooldown) {
      return this.move("half_open", now, "cooldown_elapsed");
    }
    if (this.rampStart !== null && this.rampFraction(now) === null) this.rampStart = null;
    this.probes = this.probes.filter((t) => now - t < this.config.probe_expiry_ms);
    return null;
  }

  /** Current ramp fraction, or null when not ramping. */
  rampFraction(now: number): number | null {
    if (this.state !== "closed" || this.rampStart === null) return null;
    const step = Math.floor((now - this.rampStart) / this.config.ramp_step_ms);
    const steps = this.config.ramp_steps;
    return step >= steps.length - 1 && steps.at(-1)! >= 1
      ? null
      : steps[Math.min(step, steps.length - 1)]!;
  }

  /** Would a request for `paymentId` be admitted? Does not reserve a probe slot. */
  check(now: number, paymentId: string): Admission {
    this.tick(now);
    const ramp = this.rampFraction(now);
    if (this.state === "open")
      return { allowed: false, reason: "breaker_open", ramp_fraction: null };
    if (this.state === "half_open") {
      return this.probes.length < this.config.probe_concurrency
        ? { allowed: true, probe: true, ramp_fraction: null }
        : { allowed: false, reason: "probe_in_flight", ramp_fraction: null };
    }
    if (ramp !== null && rngFor("breaker_ramp.v1", paymentId).next() >= ramp) {
      return { allowed: false, reason: "ramp_hold", ramp_fraction: ramp };
    }
    return { allowed: true, probe: false, ramp_fraction: ramp };
  }

  /** Reserve a probe slot (call right after a successful `check` that returned probe: true). */
  startProbe(now: number): void {
    this.probes.push(now);
  }

  /** Record a completed request. `probe` = it held a probe slot. */
  record(now: number, outcome: Outcome, probe: boolean): Transition | null {
    this.tick(now);
    this.add(now, outcome);
    const failed = isFailure(outcome);
    if (probe) this.probes.shift();
    if (this.state === "half_open") {
      if (!probe) return null; // stragglers sent before the breaker opened
      if (failed) {
        this.cooldown = Math.min(this.cooldown * 2, this.config.max_cooldown_ms);
        return this.move("open", now, "probe_failed");
      }
      this.probeSuccesses += 1;
      if (this.probeSuccesses >= this.config.probes_to_close) {
        this.rampStart = now;
        return this.move("closed", now, "probes_succeeded");
      }
      return null;
    }
    if (this.state !== "closed") return null;
    if (failed && this.rampFraction(now) !== null) return this.move("open", now, "ramp_failure");
    const w = this.window(now);
    if (
      w.requests >= this.config.min_requests &&
      w.failures * 1_000_000 >= this.config.error_threshold_ppm * w.requests &&
      (this.canOpen?.(now) ?? true)
    ) {
      return this.move("open", now, "error_threshold");
    }
    return null;
  }

  window(now: number): WindowCounts {
    const from = now - this.config.window_ms;
    this.buckets = this.buckets.filter((b) => b.start + this.config.bucket_ms > from);
    const w = zero();
    for (const b of this.buckets)
      for (const k of Object.keys(w) as Array<keyof WindowCounts>) w[k] += b.c[k];
    return w;
  }

  private add(now: number, outcome: Outcome) {
    const start = now - (now % this.config.bucket_ms);
    let b = this.buckets.at(-1);
    if (!b || b.start !== start) {
      b = { start, c: zero() };
      this.buckets.push(b);
    }
    b.c.requests += 1;
    if (outcome === "technical") b.c.technical += 1;
    if (outcome === "timeout") b.c.timeouts += 1;
    if (outcome === "issuer_decline") b.c.issuer_declines += 1;
    if (isFailure(outcome)) b.c.failures += 1;
  }

  private move(to: BreakerState, now: number, reason: Transition["reason"]): Transition {
    const t: Transition = {
      from: this.state,
      to,
      at_ms: now,
      reason,
      window: this.window(now),
      cooldown_ms: this.cooldown,
    };
    this.state = to;
    if (to === "open") {
      this.openedAt = now;
      this.rampStart = null;
      this.probes = [];
    }
    if (to === "half_open") this.probeSuccesses = 0;
    if (to === "closed") {
      this.buckets = []; // old failures must not immediately reopen it
      this.cooldown = this.config.cooldown_ms;
    }
    return t;
  }
}
