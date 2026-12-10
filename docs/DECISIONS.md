# RailIQ — Architecture Decision Records

Format: context → decision → consequences. Decisions are recorded before the change they
govern. Superseded decisions stay in the log.

## ADR-001 Modular monolith (2026-12-09, accepted)

**Context.** Spec §03 asks for a modular monolith and warns against premature microservices.
**Decision.** One repo and one deployable app with enforced internal module boundaries
(`lib/`, `simulator/`, later `app/`, `ml/`).
**Consequences.** Simple deployment and testing; boundaries enforced by lint + tests rather
than network hops. A separate model service is only considered after documenting trade-offs (M9).

## ADR-002 Milestone 1 is a TypeScript library + CLI; Next.js arrives in M3 (2026-12-09, accepted)

**Context.** Spec §29 restricts Phase 1 to the simulation slice and says no dashboard yet.
Next.js adds ~hundreds of transitive packages and a build pipeline the slice does not use.
**Decision.** Initialize a strict TypeScript project (Vitest, ESLint, Prettier, Zod, tsx) with
the target directory layout. Add Next.js, Tailwind, shadcn/ui and Playwright in M3 in place at
the repo root, so `lib/` and `simulator/` paths do not move.
**Consequences.** Smallest dependency surface now. `npm run build` is a `tsc` emit today; it
becomes `next build` (plus the library type-check) in M3. Deviation from the stack list is
temporary and intentional.

## ADR-003 In-memory stores for M1; PostgreSQL in M3 (2026-12-09, accepted)

**Context.** Spec §04 allows in-memory/local persistence for the first vertical slice and
requires migrations before persistent MVP features. No Postgres or Docker is installed on the
development machine; spec forbids requiring a paid account for the first slice.
**Decision.** `InMemoryAttemptStore` and in-memory provider stores, with the same invariants the
DB will enforce (unique operation keys, intent-before-call). M3 introduces Supabase CLI local
Postgres (requires Docker — owner to install) or a documented alternative.
**Consequences.** No durability or concurrency guarantees in M1; crash-recovery tests move to M5.

## ADR-004 Order-independent seeded randomness (2026-12-09, accepted)

**Context.** Spec §05/§18: strategy execution order must not change potential outcomes.
**Decision.** All draws via `rngFor(seed, ...labels)`: FNV-1a + fmix32 derive a 128-bit seed
for an sfc32 generator per label tuple (e.g. `("route_outcome", payment_id, provider_id)`).
No shared mutable stream. `Math.random()` is not used in engine or simulator.
**Consequences.** Any payment/provider outcome can be computed in isolation; reproducible across
runs and arms. Not cryptographic (not needed). Changing a label changes the world — labels are
part of the versioned scenario contract.

## ADR-005 Conditional approval model with shared latent conditions (2026-12-09, accepted)

**Context.** Spec §06 requires base rates, segment adjustments and shared failures without
double counting, and shared issuer conditions that persist across providers.
**Decision.** `target_i` (segment/base + adjustments) is the marginal approval on provider i;
a shared decline probability `q = 0.6·(1 − max target)` is drawn once per payment; route-specific
approval `p_i = target_i/(1−q)`. See SIMULATION_SPEC §4.
**Consequences.** Marginal rates match the configured matrix exactly; ~60% of the best route's
declines are unrecoverable everywhere, so naive retries cannot "win" artificially. The 0.6
fraction is an assumption to vary in experiments.

## ADR-006 Provider persists true outcome before delivery (2026-12-09, accepted)

**Context.** Spec §06/§13: an authorization can succeed at the provider while RailIQ gets no response.
**Decision.** `SimulatedProcessor` records the outcome and idempotency entry first, then
decides whether the response is delivered (timeout, lost response) — or, for a lost request,
records nothing. Status lookup has explicit `definitive` flag; `not_found`/`unavailable` are
non-definitive. Replays with the same key return the stored true result.
**Consequences.** RailIQ must model `unknown` and verify by stable reference; tests prove a
`not_found` is never treated as failure.

## ADR-007 Integer minor units with BigInt FX and HALF_UP (2026-12-09, accepted)

**Context.** Spec §04/§08: no floating-point money; currency-specific exponents; explicit rounding.
**Decision.** `amount_minor` safe integers; FX rates stored as integers ×10⁸ in an immutable
snapshot; conversion computed exactly in BigInt with one HALF_UP rounding at the end.
JPY (0) and KWD (3) included to prove exponent handling.
**Consequences.** Deterministic, auditable money math. Fee computation (M4) reuses `divRoundHalfUp`.

## ADR-008 Dependency versions pinned exactly (2026-12-09, accepted)

**Context.** Spec §01: select and lock compatible versions.
**Decision.** `npm install --save-exact`; lockfile committed. Versions at M1: TypeScript 6.0.3,
Vitest 5.1.2, ESLint 10.16.0, typescript-eslint 8.75.0, Prettier 3.10.2, Zod 4.6.7, tsx 4.23.15,
@types/node 26.6.11; Node 24.14 runtime.
**Consequences.** Reproducible installs; upgrades are explicit decisions.

## ADR-009 Amount distribution cap and presentment currency (2026-12-09, accepted)

**Context.** Spec §05 gives "$500+ 2%" with no upper bound and does not define presentment
currency for non-US issuers.
**Decision.** Cap the top bucket at $1,500 (log-uniform). Present local currency with a
per-country probability (GB 80%, DE 85%, BR 70%, IN 60%, GH 50%), else USD.
**Consequences.** Measured mean $102.42 (target ≈ $100 — reported, not forced). INR/GHS volume
exists, so currency-eligibility gaps (e.g. GHS unsupported) occur naturally in later experiments.

## ADR-010 Simulation fault injections are hidden-world controls (2026-12-09, accepted)

**Context.** Spec §21 Simulator screen requires scenarios like "timeout after approval" and
"insufficient funds"; the demo must show these deterministically without scripting fake output.
**Decision.** Scenario `injections` change only the hidden world for a given payment/provider
(first delivery). RailIQ code receives them through the same contract as natural events.
**Consequences.** Demonstrations are real engine behaviour; natural (non-injected) batches are
also shown so the injected cases aren't the only evidence.
