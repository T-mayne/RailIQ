import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../lib/clock.ts";
import { BREAKER_V1, CircuitBreaker, type Outcome } from "../../lib/health/breaker.ts";
import { HealthMonitor, percentile } from "../../lib/health/monitor.ts";

const T0 = Date.parse("2026-11-12T14:00:00.000Z");
function feed(
  b: CircuitBreaker,
  start: number,
  n: number,
  outcome: (i: number) => Outcome,
  spacing = 100,
) {
  let last = null;
  for (let i = 0; i < n; i++) last = b.record(start + i * spacing, outcome(i), false) ?? last;
  return last;
}

describe("circuit breaker (breaker.v1 defaults)", () => {
  it("never opens below the minimum sample, even at 100% errors", () => {
    const b = new CircuitBreaker();
    feed(b, T0, 29, () => "technical");
    expect(b.state).toBe("closed");
    b.record(T0 + 2_950, "technical", false);
    expect(b.state).toBe("open");
  });

  it("KNOWN LIMITATION (ADR-031): low-volume traffic never reaches min_requests, so 100% failure at 12/min never opens", () => {
    const b = new CircuitBreaker();
    for (let i = 0; i < 120; i++) b.record(T0 + i * 5_000, "technical", false); // 12 per minute for 10 min
    expect(b.state).toBe("closed");
    expect(b.window(T0 + 600_000).requests).toBeLessThan(BREAKER_V1.min_requests);
  });

  it("opens exactly at the threshold (5%), not just below it", () => {
    const below = new CircuitBreaker();
    feed(below, T0, 40, (i) => (i < 1 ? "technical" : "success")); // 2.5%
    expect(below.state).toBe("closed");
    const at = new CircuitBreaker();
    expect(feed(at, T0, 40, (i) => (i >= 38 ? "technical" : "success"))).toMatchObject({
      to: "open",
      reason: "error_threshold",
    }); // 2/40 = 5%
    expect(at.state).toBe("open");
  });

  it("issuer declines, capability rejections and success storms never open it", () => {
    const b = new CircuitBreaker();
    feed(b, T0, 500, (i) => (i % 2 ? "issuer_decline" : "other"), 10);
    feed(b, T0 + 5_000, 1_000, () => "success", 1);
    expect(b.state).toBe("closed");
    expect(b.window(T0 + 6_000).issuer_declines).toBeGreaterThan(0);
  });

  it("timeouts count as failures; old failures leave the 60 s window", () => {
    const b = new CircuitBreaker();
    feed(b, T0, 30, (i) => (i < 1 ? "timeout" : "success"));
    feed(b, T0 + 70_000, 30, (i) => (i < 1 ? "timeout" : "success"));
    expect(b.state).toBe("closed"); // 1/30 each time: the first window expired
    feed(b, T0 + 80_000, 2, () => "timeout");
    expect(b.state).toBe("open");
  });

  it("open → half-open after cooldown; one probe at a time; 5 healthy probes close; ramp 25/50/100%", () => {
    const b = new CircuitBreaker();
    feed(b, T0, 30, () => "technical");
    const opened = T0 + 2_900;
    expect(b.check(opened + 29_000, "pay_x")).toMatchObject({
      allowed: false,
      reason: "breaker_open",
    });
    expect(b.check(opened + 30_000, "pay_x")).toMatchObject({ allowed: true, probe: true });
    expect(b.state).toBe("half_open");
    let t = opened + 30_000;
    for (let i = 0; i < 5; i++) {
      expect(b.check(t, `pay_${i}`)).toMatchObject({ allowed: true, probe: true });
      b.startProbe(t);
      expect(b.check(t, "pay_other")).toMatchObject({ allowed: false, reason: "probe_in_flight" });
      b.record((t += 500), "issuer_decline", true); // a decline is a healthy response
    }
    expect(b.state).toBe("closed");
    const share = (at: number) => {
      let n = 0;
      for (let i = 0; i < 4000; i++) if (b.check(at, `pay_r${i}`).allowed) n++;
      return n / 4000;
    };
    expect(share(t + 1)).toBeCloseTo(0.25, 1);
    expect(share(t + 60_001)).toBeCloseTo(0.5, 1);
    expect(share(t + 120_001)).toBe(1);
    expect(b.rampFraction(t + 120_001)).toBeNull();
  });

  it("a failed probe reopens with a doubled (capped) cooldown; a ramp failure reopens", () => {
    const b = new CircuitBreaker();
    feed(b, T0, 30, () => "technical");
    let t = T0 + 2_900 + 30_000;
    b.check(t, "p");
    b.startProbe(t);
    expect(b.record(t + 10, "technical", true)).toMatchObject({
      to: "open",
      reason: "probe_failed",
      cooldown_ms: 60_000,
    });
    for (let k = 0; k < 4; k++) {
      t += 300_000;
      b.check(t, "p");
      b.startProbe(t);
      b.record(t + 10, "timeout", true);
    }
    expect(b.record(t + 20, "success", false)).toBeNull();
    // cooldown capped at 240 s
    expect(b.check(t + 10 + 239_000, "p").allowed).toBe(false);
    t = t + 10 + 240_000;
    for (let i = 0; i < 5; i++) {
      b.check(t, `q${i}`);
      b.startProbe(t);
      b.record((t += 10), "success", true);
    }
    expect(b.state).toBe("closed");
    expect(b.record(t + 1, "technical", false)).toMatchObject({
      to: "open",
      reason: "ramp_failure",
    });
  });

  it("an unreported probe frees its slot after probe_expiry_ms", () => {
    const b = new CircuitBreaker();
    feed(b, T0, 30, () => "technical");
    const t = T0 + 2_900 + 30_000;
    b.check(t, "p");
    b.startProbe(t);
    expect(b.check(t + 1_000, "p2").allowed).toBe(false);
    expect(b.check(t + BREAKER_V1.probe_expiry_ms, "p2")).toMatchObject({
      allowed: true,
      probe: true,
    });
  });
});

describe("health monitor", () => {
  it("a single-region incident opens only that region's breaker; healthy regions keep traffic", () => {
    const clock = new VirtualClock("2026-11-12T14:00:00.000Z");
    const m = new HealthMonitor(clock);
    for (let i = 0; i < 30; i++) {
      m.record("psp_a", "GB", "technical", 300); // EU
      m.record("psp_a", "US", "success", 200); // NA
      clock.advance(50);
    }
    expect(m.check("psp_a", "GB", "p1")).toMatchObject({
      allowed: false,
      blocked_by: { scope: "psp_a|EU", state: "open" },
    });
    expect(m.check("psp_a", "US", "p1").allowed).toBe(true);
    const events = m.drainEvents();
    expect(events.map((e) => `${e.scope}:${e.to}`)).toEqual(["psp_a|EU:open"]);
    expect(events[0]!.window).toMatchObject({ requests: 30, failures: 30 });
  });

  it("a broad incident (failures in two or more regions) opens the account-wide breaker", () => {
    const clock = new VirtualClock("2026-11-12T14:00:00.000Z");
    const m = new HealthMonitor(clock);
    for (let i = 0; i < 16; i++) {
      m.record("psp_a", "GB", "technical", 300);
      m.record("psp_a", "US", "technical", 300);
      clock.advance(50);
    }
    expect(m.check("psp_a", "BR", "p").blocked_by).toMatchObject({
      scope: "psp_a|*",
      state: "open",
    });
    expect(m.drainEvents().map((e) => e.scope)).toContain("psp_a|*");
  });

  it("percentiles, snapshots and per-minute aggregates come from recorded latencies", () => {
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95)).toBe(10);
    expect(percentile([], 0.5)).toBeNull();
    const clock = new VirtualClock("2026-11-12T14:00:10.000Z");
    const m = new HealthMonitor(clock);
    for (let i = 1; i <= 100; i++) m.record("psp_b", "US", i === 100 ? "timeout" : "success", i);
    const snap = m.snapshot().find((s) => s.scope === "psp_b|NA")!;
    expect(snap.latency_ms).toEqual({ p50: 50, p95: 95, p99: 99, n: 100 });
    expect(snap.error_rate).toBeCloseTo(0.01, 6);
    expect(m.drainMinutes()).toEqual([]); // current minute not complete
    clock.advance(60_000);
    const mins = m.drainMinutes();
    expect(mins.find((x) => x.scope === "psp_b|NA")).toMatchObject({
      requests: 100,
      timeouts: 1,
      p50_ms: 50,
      minute: "2026-11-12T14:00:00.000Z",
    });
    expect(m.drainMinutes()).toEqual([]);
  });
});
