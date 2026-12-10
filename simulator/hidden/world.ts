import { convertMinor, type FxSnapshot } from "../../lib/money/fx.ts";
import type { CurrencyCode } from "../../lib/money/currency.ts";
import { rngFor } from "../../lib/random/seeded.ts";
import type { ProviderId, SyntheticCredential } from "../../lib/payments/types.ts";
import { resolveConditions, type Scenario } from "../scenarios/scenario.ts";
import {
  AUTH_REQUIRED_RATE,
  AUTH_SUCCESS_RATE,
  BLOCKED_CREDENTIAL_RATE,
  FUNDING_ADJUSTMENT,
  ISSUER_EFFECT_MAX,
  PROVIDER_BEHAVIOR_V1,
  SEGMENT_MATRIX_V1,
  SHARED_CONDITION_MIX,
  SHARED_DECLINE_FRACTION,
  amountAdjustment,
  clampProbability,
} from "./behavior.ts";

/**
 * The hidden simulated world: the issuer side and latent customer/account conditions.
 * Shared by all simulated providers (a card blocked at the issuer is blocked everywhere),
 * but each provider keeps its own independent operational store.
 *
 * Draws are keyed by (scenario seed, label, payment_id[, provider_id]) — never by call order —
 * so potential outcomes are fixed regardless of routing strategy or execution order.
 */

export type SharedCondition = keyof typeof SHARED_CONDITION_MIX | "card_blocked" | null;

export class HiddenWorld {
  private readonly credentials = new Map<string, SyntheticCredential>();
  /** M8 (ADR-041): resubmitted payment id -> original request's id, for issuer state only. */
  private readonly issuerKeyOf = new Map<string, string>();

  /**
   * Evaluator/experiment-runner only: a resubmission of the same purchase as a NEW payment
   * shares the original's persistent issuer condition (funds, fraud flag, blocked card).
   * Route outcomes, technical errors and latency remain fresh draws for the new payment.
   */
  linkResubmission(newPaymentId: string, originalPaymentId: string): void {
    this.issuerKeyOf.set(
      newPaymentId,
      this.issuerKeyOf.get(originalPaymentId) ?? originalPaymentId,
    );
  }

  constructor(
    readonly scenario: Scenario,
    readonly fx: FxSnapshot,
    credentials: Iterable<SyntheticCredential>,
  ) {
    for (const c of credentials) this.credentials.set(c.credential_id, c);
  }

  credential(credentialId: string): SyntheticCredential | undefined {
    return this.credentials.get(credentialId);
  }

  /** Target P(approve | submitted, no technical failure) for provider i, after adjustments. */
  targetApproval(
    credential: SyntheticCredential,
    provider: ProviderId,
    amountMinor: number,
    currency: CurrencyCode,
    at?: Date,
  ): number {
    const seg = SEGMENT_MATRIX_V1[`${credential.issuer_country}:${credential.card_network}`];
    const base = seg ? seg[provider] : PROVIDER_BEHAVIOR_V1[provider].base_approval;
    const usd = convertMinor(amountMinor, currency, "USD", this.fx);
    const issuerEffect =
      (rngFor(this.scenario.seed, "issuer_effect", credential.issuer_id, provider).next() * 2 - 1) *
      ISSUER_EFFECT_MAX;
    // Drift / degradation windows shift the hidden target (never visible to RailIQ).
    const shift = at
      ? (resolveConditions(this.scenario, provider, at, {
          issuer_country: credential.issuer_country,
          currency,
          card_network: credential.card_network,
        }).approval_shift ?? 0)
      : 0;
    return clampProbability(
      base +
        amountAdjustment(usd) +
        FUNDING_ADJUSTMENT[credential.funding_type] +
        issuerEffect +
        shift,
    );
  }

  /** Probability of a shared (cross-provider) issuer decline for this payment. */
  sharedDeclineProbability(
    credential: SyntheticCredential,
    amountMinor: number,
    currency: CurrencyCode,
    at?: Date,
  ): number {
    const providers: ProviderId[] = ["psp_a", "psp_b", "psp_c"];
    const best = Math.max(
      ...providers.map((p) => this.targetApproval(credential, p, amountMinor, currency, at)),
    );
    return SHARED_DECLINE_FRACTION * (1 - best);
  }

  /** Persistent latent issuer-side conditions for a payment. Same for every provider. */
  sharedCondition(
    paymentId: string,
    credential: SyntheticCredential,
    amountMinor: number,
    currency: CurrencyCode,
    at?: Date,
  ): SharedCondition {
    if (
      rngFor(this.scenario.seed, "blocked", credential.credential_id).chance(
        BLOCKED_CREDENTIAL_RATE,
      )
    )
      return "card_blocked";
    // Blocked cards are part of the shared-decline budget q, not on top of it (ADR-011):
    // P(blocked) + (1 − P(blocked))·q' = q  ⇒  q' = (q − b)/(1 − b).
    const q = this.sharedDeclineProbability(credential, amountMinor, currency, at);
    const qPrime = Math.max(0, (q - BLOCKED_CREDENTIAL_RATE) / (1 - BLOCKED_CREDENTIAL_RATE));
    const rng = rngFor(
      this.scenario.seed,
      "shared_condition",
      this.issuerKeyOf.get(paymentId) ?? paymentId,
    );
    if (!rng.chance(qPrime)) return null;
    return rng.weighted(SHARED_CONDITION_MIX);
  }

  /** Route-specific approval conditional on no shared condition: p_i = target_i / (1 - q). */
  routeApproves(
    paymentId: string,
    credential: SyntheticCredential,
    provider: ProviderId,
    amountMinor: number,
    currency: CurrencyCode,
    at?: Date,
  ): boolean {
    const target = this.targetApproval(credential, provider, amountMinor, currency, at);
    const q = this.sharedDeclineProbability(credential, amountMinor, currency, at);
    const p = Math.min(1, target / (1 - q));
    return rngFor(this.scenario.seed, "route_outcome", paymentId, provider).chance(p);
  }

  authenticationRequired(paymentId: string, credential: SyntheticCredential): boolean {
    if (!credential.supports_authentication) return false;
    return rngFor(this.scenario.seed, "sca_required", paymentId).chance(
      AUTH_REQUIRED_RATE[credential.issuer_country],
    );
  }

  authenticationSucceeds(paymentId: string): boolean {
    return rngFor(this.scenario.seed, "sca_result", paymentId).chance(AUTH_SUCCESS_RATE);
  }
}
