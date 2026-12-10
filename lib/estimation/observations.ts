import type { CurrencyCode } from "../money/currency.ts";
import type {
  CardNetwork,
  CountryCode,
  FundingType,
  ProviderId,
  TokenType,
} from "../payments/types.ts";

/**
 * A logged routing observation (spec §07 "normalized historical observation", CRED-06).
 * This is RailIQ's OWN record of an attempt it actually made: pre-decision features known at
 * decision time, the allocation probability of the chosen route, and the observed outcome.
 * Outcomes of routes that were not chosen are never recorded (they were never observed).
 */
export type ObservationLabel =
  | "approved"
  | "issuer_declined"
  | "technical_failure"
  | "capability_failure"
  | "requires_action"
  | "unresolved";

export type Region = "NA" | "EU" | "LATAM" | "APAC" | "AFRICA";

export const REGION_OF: Record<CountryCode, Region> = {
  US: "NA",
  GB: "EU",
  DE: "EU",
  BR: "LATAM",
  IN: "APAC",
  GH: "AFRICA",
};

export interface DecisionFeatures {
  issuer_id: string;
  issuer_country: CountryCode;
  card_network: CardNetwork;
  funding_type: FundingType;
}

export interface RoutingObservation extends DecisionFeatures {
  observation_id: string;
  payment_id: string;
  attempt_id: string;
  created_at: string;
  processor_id: ProviderId;
  account_id: string;
  region: Region;
  token_type: TokenType;
  currency: CurrencyCode;
  amount_minor: number;
  amount_usd_minor: number;
  attempt_context: "first_attempt";
  allocation_strategy: string;
  eligible_processors: ProviderId[];
  allocation_probability: number;
  label: ObservationLabel;
  /** How the label was learned: direct response, or a later authoritative status lookup. */
  resolved_by: "response" | "status_lookup" | null;
  final: boolean;
  raw_code: string | null;
  normalized_reason: string | null;
  failure_class: string | null;
  latency_ms: number | null;
  estimated_fee_minor: number;
  fee_currency: CurrencyCode;
  pricing_version: string;
  registry_version: string;
  policy_version: string;
}

/** The approval target uses issuer decisions only (EST-02); other labels are reported. */
export const isIssuerDecided = (o: Pick<RoutingObservation, "label">) =>
  o.label === "approved" || o.label === "issuer_declined";
