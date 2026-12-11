# RailIQ — Security, Access and Non-Production Boundary

Source: [spec](spec/MASTER_SPEC.md) §22, §24. RailIQ is a **non-production** prototype. It is
not PCI DSS certified, has no network or acquiring approvals, and is not production-ready.

## 1. Data rules

- No real PAN, CVV, expiry date or real customer PII — anywhere. Synthetic credentials carry
  metadata only (issuer, network, funding, token type). There are no PAN/CVV/expiry fields in
  any schema.
- Generator output is scanned for PAN-shaped digit runs (13–19 digits) and the test suite
  fails if any appear (`PAN_LIKE` in `simulator/generators/population.ts`).
- No real card vault. Credential portability is simulated by token type only.
- Logs and stored provider payloads are sanitized/redacted (M3+).

## 2. Secrets

- Phase 1 needs **no secrets**. `.env*` files are git-ignored; only `.env.example` with
  placeholders is committed.
- From M3: server-only environment variables; never exposed to browser bundles
  (`import "server-only"`); service-role keys never in frontend code.
- Stripe (V2): test keys only. Startup and adapter checks reject `sk_live_`/`rk_live_` keys and
  any live-mode object. `tests/unit/boundaries.test.ts` fails if live-key patterns appear in source.
- Secret scanning: `npm run security:scan` (own script, no new dependency; ADR-044) over tracked
  and untracked files and the `.next` build output, including the exact `.env.local` values.

## 3. Application security (M3+)

Input validation (Zod) on every route; payload size and rate limits; CSRF protection on
cookie-authenticated mutations; outbound requests restricted to approved provider endpoints;
webhook signature verification on raw payloads; secure, expiring sessions; API keys hashed at
rest, scoped to merchant + environment, revocable; dependency versions pinned (`--save-exact`)
and reviewed.

## 4. Roles

| Role          | Can                                                                    |
| ------------- | ---------------------------------------------------------------------- |
| Viewer        | View permitted analytics/transactions; scoped read-only Copilot        |
| Analyst       | Viewer + run simulations/experiments, draft policies                   |
| Administrator | Analyst + activate policies, configure provider accounts, manage users |

Authorization is enforced server-side on every action, with PostgreSQL RLS as defense in depth.
Service roles bypass RLS, so explicit server-side checks remain mandatory. Row scope includes
environment and run where relevant. Exports and debug traces are scoped.

## 5. Public demo abuse prevention

Per-visitor isolated synthetic workspaces; short-lived sessions; quotas on experiment size,
concurrency, request rate, storage and AI spend; sanitized errors; safe reset; retention and
cleanup policy for public sessions; no real sandbox secret ever exposed; sandbox mutations
owner-gated. Visible non-production disclaimer and feedback link. No visitor can affect
another's policies or shared configuration.

## 6. Copilot guardrails (V2)

Read-only typed tools; no arbitrary SQL, no payments/refunds/credential access, no policy
activation (drafts only). Tenant/role scope enforced server-side independent of the prompt.
Record contents treated as data (prompt-injection resistant); bounded time/rows/runs; tool
invocations logged with evidence IDs. No-key demo mode is a labelled deterministic guided
investigation, never fake LLM output.

## 7. Production gaps {#production-gaps}

A real deployment would additionally need: merchant contracts; acquiring/network and
credential-portability arrangements; applicable PCI DSS and security obligations; SCA and
network retry-rule compliance; risk controls; data-processing agreements; privacy and
retention controls; reconciliation and settlement operations; monitoring and on-call; incident
response; capacity testing; disaster recovery; audit; legal and regulatory review. Cross-merchant
learning requires data rights/consent and proof of generalization. RailIQ is not a regulated
funds-custody service. **None of these is fulfilled by this prototype.**

## 8. Milestone 1 status

| Control                                                           | Status                                      |
| ----------------------------------------------------------------- | ------------------------------------------- |
| No real card data; PAN-shape scan                                 | ✅ tested                                   |
| No secrets required; `.env*` ignored; `.env.example` placeholders | ✅                                          |
| Live-key pattern scan of source                                   | ✅ tested                                   |
| Hidden simulator state unreachable from `lib/`                    | ✅ ESLint rule + test                       |
| Pinned dependency versions                                        | ✅ `package.json` exact versions + lockfile |
| Auth, RLS, rate limits, webhook signatures                        | ⏳ M3/M6                                    |

## 9. M8b security / QA pass (V1 release check, 2026-12-10)

| Check                                                                 | Evidence                                                                                                   |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Secret scan of repo + build output (`npm run security:scan`)          | 830 files, 4 `.env.local` secret values: no findings (two test fixtures carry `allow-fixture` markers)     |
| `npm audit` (all / production only)                                   | 0 vulnerabilities / 0 vulnerabilities; all 18 dependencies pinned to exact versions                        |
| Isolation sweep (merchant scope on every route family, key + session) | `tests/integration/isolation-sweep.test.ts` (memory + Postgres)                                            |
| Experiment scope, roles, CSRF origin, bounds, rate limit, restart     | `tests/integration/experiments-api.test.ts` (memory + Postgres)                                            |
| Log redaction                                                         | Server logs carry request id + error message only; no bodies, keys or cookies (reviewed `console.*` sites) |
| Payload size limit                                                    | 64 KiB on every JSON body (`readJson`)                                                                     |
| Lab abuse limits                                                      | ≤ 5,000 requests × 3 seeds × 4 arms; 1 running job per workspace; 10 starts per workspace per hour         |
| Production gaps                                                       | §7 and [LIMITATIONS.md](LIMITATIONS.md); none fulfilled                                                    |
