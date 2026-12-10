/**
 * Clocks. Simulation code takes a Clock so that time is deterministic and can be advanced
 * without real waiting. Real (wall-clock) time is used only for interactive/sandbox paths.
 */
export interface Clock {
  now(): Date;
}

export class VirtualClock implements Clock {
  private ms: number;

  constructor(start: string | Date = "2026-11-01T00:00:00.000Z") {
    this.ms = new Date(start).getTime();
    if (Number.isNaN(this.ms)) throw new Error(`Invalid clock start: ${String(start)}`);
  }

  now(): Date {
    return new Date(this.ms);
  }

  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new Error("VirtualClock can only move forward");
    this.ms += ms;
  }

  /** Move forward to `to` if it is later than now; otherwise do nothing. */
  advanceTo(to: string | Date): void {
    const next = new Date(to).getTime();
    if (next > this.ms) this.ms = next;
  }

  set(to: string | Date): void {
    const next = new Date(to).getTime();
    if (next < this.ms) throw new Error("VirtualClock can only move forward");
    this.ms = next;
  }
}

export const systemClock: Clock = { now: () => new Date() };
