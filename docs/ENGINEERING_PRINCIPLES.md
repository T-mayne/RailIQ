# Engineering principles

The rules every change to RailIQ follows. Code comments cite them as "engineering rule N".

## Rules

1. Synthetic credentials and test-mode integrations only; never collect real PANs/CVVs or real customer PII.
2. Store money in validated integer minor units and use explicit currency/rounding rules.
3. Separate canonical payments, individual attempts, operations, provider state and lifecycle events.
4. Persist operation intent before provider calls; never automatically reroute an unresolved authorization.
5. Apply mandatory eligibility, credential compatibility, authentication and risk rules before optimization.
6. Keep hidden simulation parameters and evaluator-only outcomes inaccessible to the router/model.
7. Never fabricate KPIs, experimental results, test results or provider performance.
8. Version pricing, policies, models, data and scenarios; preserve historical decisions.
9. Test financial invariants, concurrent operations, isolation and adverse scenarios before completing features.
10. Protect server secrets, enforce merchant/workspace scope, redact logs and isolate environments.
11. Avoid unnecessary dependencies; document material decisions and known limitations.
12. Use reproducible experiments and actual records; no dashboard-only prototypes.
13. Update documentation and traceability after every milestone; explain technical concepts to the product owner.

## Code boundaries

| Directory    | Contains                                                                                                                             | May import           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| `lib/`       | RailIQ orchestration: money, types, contract, recorder, eligibility, pricing, estimation, routing, experiment definitions/statistics | `lib/` only          |
| `simulator/` | Synthetic world, hidden behavior, simulated providers                                                                                | `lib/`, `simulator/` |
| `server/`    | Next.js composition root (`server-only`): wires lib + simulator                                                                      | anything             |
| `app/`       | Next.js routes/pages; thin adapters over `lib/api` and `server/`                                                                     | `lib/`, `server/`    |
| `supabase/`  | Local Supabase config and SQL migrations                                                                                             | —                    |
| `scripts/`   | CLIs that compose lib + simulator                                                                                                    | anything             |
| `tests/`     | Vitest suites and fixtures                                                                                                           | anything             |

`lib/` must also stay framework-agnostic (no `server/`, `app/`, `next`, `react` imports).
`lib/ → simulator/` imports are blocked by ESLint (`no-restricted-imports`) and by
`tests/unit/boundaries.test.ts`. `simulator/hidden/**` is evaluator-only.

## Conventions

- TypeScript strict, ES modules, explicit `.ts` import extensions (run via `tsx`/Vitest; build
  rewrites them).
- Money: `amount_minor` integers + ISO currency; FX via `lib/money/fx.ts` with a stored snapshot;
  rounding HALF_UP via `divRoundHalfUp`.
- Randomness: only `rngFor(seed, ...labels)` from `lib/random/seeded.ts`; never `Math.random()`
  in simulation or engine code. Labels must not depend on execution order.
- IDs: synthetic prefixes (`pay_`, `cus_`, `cred_`, `iss_`, `att_`, `merchant_`).
- Next.js server code (from M3) must `import "server-only"` in modules that touch secrets or the
  simulator.
