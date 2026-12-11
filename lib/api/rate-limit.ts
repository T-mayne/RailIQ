/**
 * In-memory sliding-window limits for the public demo (ADR-045). One server instance, so
 * process memory is the source of truth; a restart resets the counters.
 */
export interface WindowLimit {
  limit: number;
  windowMs: number;
}

export function createRateLimiter(limits: { perClient: WindowLimit; perSite: WindowLimit }) {
  const clients = new Map<string, number[]>();
  const site: number[] = [];

  const prune = (hits: number[], now: number, windowMs: number) => {
    while (hits.length && hits[0]! <= now - windowMs) hits.shift();
  };

  return {
    /** Records a hit and returns null, or returns which limit refused it (nothing recorded). */
    take(clientKey: string, now: number): null | { scope: "client" | "site"; retryAfterS: number } {
      const mine = clients.get(clientKey) ?? [];
      prune(mine, now, limits.perClient.windowMs);
      prune(site, now, limits.perSite.windowMs);
      if (mine.length >= limits.perClient.limit)
        return {
          scope: "client",
          retryAfterS: Math.ceil((mine[0]! + limits.perClient.windowMs - now) / 1000),
        };
      if (site.length >= limits.perSite.limit)
        return {
          scope: "site",
          retryAfterS: Math.ceil((site[0]! + limits.perSite.windowMs - now) / 1000),
        };
      mine.push(now);
      site.push(now);
      clients.set(clientKey, mine);
      if (clients.size > 10_000)
        for (const k of [...clients.keys()].slice(0, 5_000)) clients.delete(k);
      return null;
    },
  };
}

/**
 * Client key from X-Forwarded-For. The hosting router (Heroku, DigitalOcean) APPENDS the
 * address it saw, so the last entry is the one a client cannot forge; earlier entries are
 * whatever the client sent. "unknown" when absent.
 */
export function clientKeyOf(req: Request): string {
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim());
  return (hops.filter(Boolean).at(-1) || req.headers.get("x-real-ip") || "unknown").slice(0, 64);
}
