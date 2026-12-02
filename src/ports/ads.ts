/**
 * Ads domain port. Campaign creation and updates are Proba-domain operations
 * against Proba campaign identity/blueprint/state. Provider adapters
 * (Reddit, Microsoft, Google, Meta) sit below this domain and are not
 * called from generic limbs or the coordinator.
 *
 * Updates MUST address a Proba campaign id that the domain maps to real
 * provider campaign/ad-group/ad ids. This gateway never invents provider ids.
 *
 * Unconfigured implementations must throw / return ok:false. Never fabricate
 * a successful provider mutation. Preflight must not invent a verified
 * balance from config or health.
 */

import type { AdsPreflightQuery, AdsPreflightReport } from '../types/preflight.js';

export interface AdsDomainAction {
  traceId: string;
  workspaceId: string;
  userId: string;
  goalId?: string;
  verb: string;
  args: Record<string, unknown>;
  idempotencyKey: string;
  goalLifetimeCap?: number;
  goalDailyCap?: number;
  signal?: AbortSignal;
}

export interface LearnedConstraint {
  platform: string;
  field: string;
  value: number;
  currency: string;
  source: 'platform_error';
  observedAt: string;
}

export type AdsDomainResult =
  | {
      ok: true;
      data: {
        probaCampaignId: string;
        mappings?: Array<{
          probaCampaignId: string;
          provider: 'reddit' | 'microsoft' | 'google' | 'meta';
          providerCampaignId: string;
          providerAdGroupId?: string;
          providerAdId?: string;
        }>;
        [key: string]: unknown;
      };
      learnedConstraints?: LearnedConstraint[];
    }
  | { ok: false; code: string; message: string; details?: { parsedMinimumDaily?: number; currency?: string; [key: string]: unknown }; learnedConstraints?: LearnedConstraint[] };

/** Read-only contract check: would Ads apply these create args / this targeting exactly? */
export interface AdsValidateQuery {
  workspaceId: string;
  /** Sent as x-trace-id so Ads audits its provider calls under the run's trace. */
  traceId?: string;
  userId: string;
  goalId?: string;
  /** Full ads.create_campaign args (as they would be sent), or… */
  args?: Record<string, unknown>;
  /** …just a platform + targeting (a plan card's proposed audience). */
  platform?: string;
  targeting?: Record<string, unknown>;
  signal?: AbortSignal;
}

export type AdsValidateResult =
  | { ok: true; providerTargeting?: Record<string, unknown> }
  | { ok: false; code: string; message: string };

/** What a platform itself reports as minimum budgets for the connected ad account (read-only). */
export type AdsPlatformMinimums =
  | { ok: true; platform: string; currency: string; source: 'platform_api'; endpoint: string; asOf: string; unit: string; fields: Record<string, number> }
  | { ok: false; platform: string; code: string; message: string };

export interface AdsPlatformMinimumsQuery {
  workspaceId: string;
  userId: string;
  goalId?: string;
  traceId?: string;
  platform: 'meta' | 'reddit';
  signal?: AbortSignal;
}

export interface AdsDomainPort {
  readonly name: string;
  /** False when ADS_DOMAIN_URL is unset — executor must fail closed. */
  readonly configured: boolean;
  execute(action: AdsDomainAction): Promise<AdsDomainResult>;
  /**
   * Authoritative workspace/provider readiness + billing claim.
   * Health/config is not a verified balance. Test doubles only in tests.
   */
  preflight(query: AdsPreflightQuery): Promise<AdsPreflightReport>;
  /**
   * Ads' own create parser + platform targeting rules + provider lookups, with no writes.
   * Run before asking the operator, so an approval is never spent on args Ads would refuse or narrow.
   * Unreachable / unsupported must return ok:false (fail closed), never ok:true.
   */
  validateCampaign(query: AdsValidateQuery): Promise<AdsValidateResult>;
  /** Read-only: the platform's own minimum budgets for the connected account. Absent/unreachable = ok:false, never a default. */
  platformMinimums?(query: AdsPlatformMinimumsQuery): Promise<AdsPlatformMinimums>;
}
