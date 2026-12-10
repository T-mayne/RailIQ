# RailIQ — Test Plan

Source: [spec](spec/MASTER_SPEC.md) §23. Tools: Vitest (unit/integration), Playwright (E2E,
from M7). CI (from M3, GitHub Actions — not yet created): lint, type-check, unit/integration,
build, targeted E2E. Skipped tests are reported as skipped, never as passed.

## 1. Implemented in M1

| Suite            | File                                                                                      | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Money            | `tests/unit/money.test.ts`                                                                | Per-currency exponents (USD 2, JPY 0, KWD 3); rejects excess precision and non-integers; HALF_UP rounding; FX conversion incl. cross rates; missing-rate rejection                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Randomness       | `tests/unit/random.test.ts`                                                               | Seed reproducibility; label sensitivity; order-independence; uniformity; weighted sampling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Generator        | `tests/unit/generator.test.ts`                                                            | Byte-identical output for same seed; different seeds differ; schema/reference/order/bounds validation; no PAN-like data or card fields; country and amount mixes within tolerance; average plausibility; demand spike; PSP-token non-portability; repeat customers                                                                                                                                                                                                                                                                                                                   |
| Boundaries       | `tests/unit/boundaries.test.ts`                                                           | `lib/` never imports `simulator/`; no live-key patterns in source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Adapter contract | `tests/integration/processor-contract.ts` (reusable) run by `simulated-processor.test.ts` | authorize + status lookup; idempotent replay; idempotency conflict; confirmed decline shape; capture ≤ authorized, no double capture; refund ≤ captured; void only uncaptured; unknown reference non-definitive; no hidden fields leaked; health                                                                                                                                                                                                                                                                                                                                     |
| Simulated PSP A  | `tests/integration/simulated-processor.test.ts`                                           | Technical failure leaves no authorization; **approved-then-response-lost** (unknown to RailIQ, authorized at provider, recoverable via lookup, replay does not double-authorize); lost request (nothing recorded, non-definitive lookup); visibility lag; status API unavailable; authentication required → resume; failed authentication; capability rejection; PSP-token non-portability; outage; order-independent determinism; outcome mix; shared condition identical across providers; independent provider stores; bounded probabilities; lost response consumes full timeout |
| Attempt recorder | `tests/integration/attempt-recorder.test.ts`                                              | Intent persisted before provider call; adapter exception → unknown (not failure); unknown → verified authorized; `not_found` keeps unknown; raw vs normalized codes; duplicate operation key refused                                                                                                                                                                                                                                                                                                                                                                                 |

Run: `npm test` (or `npm run verify` for the full gate). Results for M1 are in
[reports/M1_COMPLETION_REPORT.md](reports/M1_COMPLETION_REPORT.md).

## 2. Planned unit tests (by milestone)

Pricing and surcharges, eligibility and incompatible credentials (M4); sparse estimates and
smoothing, bounded probabilities, no-history fallback (M4); strategy rankings incl. spec
fixtures ($24.924 / $26.384 / $25.025), tie-breaks, missing-predictor fallback, retry policy
(M5); circuit-breaker thresholds and recovery (M6); state machine (M3); metric denominators and
no double counting (M7); model inference parity Python↔TS (M9); experiment determinism (M8).

## 3. Planned integration scenarios

Normal authorization + full capture; primary confirmed failure → eligible fallback;
insufficient funds / fraud / prohibited retry; customer authentication; timeout after
successful authorization (✅ at adapter + recorder level in M1); unresolved status persists
(✅ M1); duplicate API requests and conflicting replay; concurrent requests and crashes around
the provider call; repeated/out-of-order webhooks; status reconciliation; no eligible route;
all providers unhealthy; capture/refund affinity; over-capture/over-refund blocked (✅ adapter
level M1); fee and settlement discrepancies; cross-merchant and cross-environment denial;
hidden simulator data unavailable to router (✅ static boundary M1); reproducible experiment;
negative result not suppressed.

## 4. Planned E2E (Playwright, M7+)

Create payment and inspect trace; filter/export; draft/activate policy; outage + recovery;
compare strategies; view evidence; reset workspace; authorization/capture states;
mobile/keyboard; Copilot grounding and no unauthorized mutation; error/empty/loading/quota states.

## 5. Release gate

No stage ships with failing mandatory financial safety, isolation or data-integrity tests.
Optional V2/V3 features are labelled missing/disabled. Each milestone report lists executed
commands, actual counts, failures, skips and open issues.
