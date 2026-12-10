# RailIQ — Merchant API Specification

Contract: [openapi/openapi.yaml](openapi/openapi.yaml) (OpenAPI 3.1). Source:
[spec](spec/MASTER_SPEC.md) §09, §14, §19, §21.

**Implementation status (M3):** `POST /payments`, `GET /payments/{id}`,
`GET /payments/{id}/attempts`, `POST /payments/{id}/capture` and `POST /payments/{id}/cancel` are
implemented in `lib/api/payments-api.ts` and served by Next.js. Everything else below is design
only. `tests/unit/openapi-conformance.test.ts` checks routes, status enum and error codes against
the OpenAPI file. Semantics: ADR-018 to ADR-020.

## 1. Conventions

- Base path `/api/v1`. JSON only. All amounts are integer minor units + ISO currency.
- Auth: `Authorization: Bearer <merchant_test_api_key>` (hashed at rest, scoped to merchant +
  environment, revocable). Live-looking keys are rejected.
- `Idempotency-Key` required on all POSTs that create or mutate financial state.
- Every response carries `request_id`; requests may pass `X-Correlation-Id`.
- Errors:
  ```json
  {
    "error": {
      "code": "idempotency_conflict",
      "message": "…",
      "request_id": "req_…",
      "retryable": false,
      "payment_id": "pay_…"
    }
  }
  ```
- Pagination: cursor-based (`limit` ≤ 100, `starting_after`). Filtering by query params.
- Rate limits: per key and per demo workspace; `429` with `Retry-After`.
- Every resource includes `"environment": "simulation" | "sandbox"`.

## 2. Status semantics

A `2xx` is **not** proof of authorization — read `status`. A timeout is **not** proof of
failure.

| HTTP                    | Meaning                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| 201                     | Payment created; `status` is authoritative at time of response (`authorized`, `requires_action`, `failed`, …) |
| 202                     | Accepted; outcome pending/unknown — poll `GET /payments/{id}` or wait for webhook                             |
| 200                     | Idempotent replay of an identical request (same body as the original response)                                |
| 400 / 422               | Validation error (schema / business rule)                                                                     |
| 401 / 403               | Authentication / scope                                                                                        |
| 404                     | Not found within caller's merchant + environment scope                                                        |
| 409                     | `idempotency_conflict` (reused key, different payload) or invalid state transition                            |
| 422 `no_eligible_route` | No eligible, healthy route — no authorization was attempted                                                   |
| 429                     | Rate limited                                                                                                  |

Payment `status` values: `routing`, `authorizing`, `requires_action`, `authorized`,
`unknown` (verification in progress), `failed`, `capture_pending`, `captured`,
`cancel_pending` (ADR-019), `cancelled`, `partially_refunded`, `refunded`.

Idempotent replays return the original body with HTTP 200 and header `Idempotent-Replayed: true`.
A reused key with a different body → 409 `idempotency_conflict`; while the original is still
running → 409 `idempotency_in_progress` (retryable). Responses carry `X-Request-Id` (not a body
field) and echo a valid `X-Correlation-Id`. Capture and cancel responses include
`operation: {type, outcome, raw_code?}`; `202` means the provider outcome is unknown.

## 3. Endpoints (phase-gated)

| Method & path                                                    | Purpose                                                                        | Milestone   |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------- |
| POST /payments                                                   | Create + eligibility/scoring + policy strategy + authorize (≤1 retry)          | M3/M4/M5 ✅ |
| GET /payments/{id}                                               | Retrieve canonical payment                                                     | M3          |
| GET /payments/{id}/attempts                                      | Attempts (fee estimates) + `routing_decisions` evidence                        | M3/M4       |
| POST /payments/{id}/capture                                      | Full capture (partial V2), same processor                                      | M3          |
| POST /payments/{id}/cancel                                       | Void an uncaptured authorization                                               | M3/V2       |
| POST /payments/{id}/refunds                                      | Refund ≤ captured, same processor                                              | V2          |
| POST /payments/{id}/authentication                               | Resume after simulated customer authentication (same provider + attempt)       | M5 ✅       |
| GET /processors                                                  | Processor accounts + capabilities (M4: config in code, DB and `npm run score`) | M7          |
| GET /processors/health                                           | Health + breaker state                                                         | M6          |
| POST /processors/{id}/simulate-outage                            | Simulation-only fault control                                                  | M6          |
| GET/PUT /processors/{id}/account, /fee-schedules                 | Configuration (admin; M4: versioned in code + DB)                              | M7          |
| GET/POST /routing/policies; POST …/{version}/activate, …/archive | Policy versions (M5: `npm run policy` CLI; HTTP admin in M7)                   | M5/M7       |
| POST /experiments; GET /experiments/{id}                         | Create run, status/results                                                     | M8          |
| GET /analytics/overview, /analytics/breakdowns                   | Metrics                                                                        | M7          |
| POST /copilot/query                                              | Read-only analyst                                                              | M13 (V2)    |
| POST /webhooks/providers/{provider}                              | Provider webhook ingestion (separate from merchant events)                     | M6/M11      |
| GET/POST/DELETE /developers/test-keys                            | Sandbox key management                                                         | M7          |
| GET /exports/{resource}                                          | CSV/JSON exports                                                               | M7          |

### M5 semantics

- **Policy pinning.** A payment stores the policy version active when it was created
  (`policy_version`, e.g. `pol_merchant_nova_simulation_v1`); retries, verification and recovery
  use it even if a newer version is activated meanwhile.
- **One retry.** After a confirmed technical failure / processor unavailable, the create
  response may show an authorization from a second processor. `GET …/attempts` then lists two
  attempts (`attempt_context: first_attempt | retry`) and two routing decisions; the retry
  decision carries `retry.{failed_attempt_id, failed_processor, why}` and never includes the
  failed processor among its candidates. Issuer declines are not retried.
- **Unknown is never failed over.** `202` + `status: unknown`; `GET /payments/{id}` re-checks the
  original provider. Unresolved payments are also queued and re-checked by recovery with backoff.
- **Authentication.** `requires_action` responses include `next_action: {type: "authenticate",
authentication_id}`. `POST /payments/{id}/authentication` (Idempotency-Key required; body
  `{simulated_result?: "succeeded" | "failed"}` — simulation only) resumes the same attempt on
  the same provider and returns `200` with the final status (`202` if the resume outcome is
  unknown). `409 invalid_state` if the payment is not `requires_action`.
- **Internal (simulation only).** `POST /api/internal/recover` and
  `POST /api/internal/simulation/faults` require `RAILIQ_ADMIN_TOKEN`, never a merchant key, and
  return 404 when no token is configured.

## 4. Example

```http
POST /api/v1/payments
Authorization: Bearer rk_test_…
Idempotency-Key: order_10001_payment
Content-Type: application/json

{"order_id":"order_10001","amount_minor":10000,"currency":"USD",
 "credential_id":"cred_001","capture_method":"manual","metadata":{"channel":"ecommerce"}}
```

```json
{
  "id": "pay_10001",
  "status": "authorized",
  "amount_minor": 10000,
  "currency": "USD",
  "processor": "psp_b_simulated",
  "attempt_count": 1,
  "environment": "simulation"
}
```

(Illustrative response from the spec; not output of a running system.)

## 5. Merchant-facing events (planned)

`payment.authorized`, `payment.failed`, `payment.requires_action`, `payment.captured`,
`payment.capture_failed`, `payment.refunded`, `payment.refund_failed`,
`payment.settled` (V2). Delivered with signatures, at-least-once, with event IDs for dedupe.
Provider webhooks are ingested on separate routes and never forwarded raw.
