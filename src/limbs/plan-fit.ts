/**
 * What a drafted plan must fit before the operator ever sees it, for ANY destination URL:
 *   - spend: the per-goal caps the Ads domain enforces at launch (same env names, ADS_GOAL_DAILY_CAP and
 *     ADS_GOAL_LIFETIME_CAP), so the brain drafts inside them instead of drafting a plan Ads will refuse;
 *   - measurement: metrics that need conversion tracking on the destination (landing_page_views, signups,
 *     conversions) are only allowed when that tracking is verified; otherwise clicks, ctr or cpc.
 * The checks return a reason the brain reads on its next loop and fixes itself.
 */

export interface GoalSpendCaps {
  /** Max spend per goal per day, in the goal currency. */
  dailyCap?: number;
  /** Max total spend per goal, in the goal currency. */
  lifetimeCap?: number;
}

/** Ads sets an end date this many days out when a create carries none (ad-domain DEFAULT_CAMPAIGN_DAYS). */
export const DEFAULT_RUN_DAYS = 7;

/** Metrics a platform can only report when the destination fires a verified pixel / conversion event. */
export const TRACKING_METRICS: readonly string[] = Object.freeze(['landing_page_views', 'signups', 'conversions']);
export const UNTRACKED_METRICS: readonly string[] = Object.freeze(['clicks', 'ctr', 'cpc']);

function positive(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function spendCapsFromEnv(env: NodeJS.ProcessEnv): GoalSpendCaps {
  const dailyCap = positive(env.ADS_GOAL_DAILY_CAP);
  const lifetimeCap = positive(env.ADS_GOAL_LIFETIME_CAP);
  return { ...(dailyCap ? { dailyCap } : {}), ...(lifetimeCap ? { lifetimeCap } : {}) };
}

/** Tighten workspace env caps with the operator lifetime total (and derived daily). Never loosens. */
export function mergeSpendCaps(env: GoalSpendCaps, goal?: { lifetimeCap?: number; dailyCap?: number } | null): GoalSpendCaps {
  const nums = (...xs: Array<number | undefined>) => xs.filter((n): n is number => typeof n === 'number' && n > 0);
  const lifetimeCap = nums(env.lifetimeCap, goal?.lifetimeCap);
  const lifetime = lifetimeCap.length ? Math.min(...lifetimeCap) : undefined;
  const dailyCap = nums(env.dailyCap, goal?.dailyCap, lifetime);
  const daily = dailyCap.length ? Math.min(...dailyCap) : undefined;
  return { ...(daily ? { dailyCap: daily } : {}), ...(lifetime ? { lifetimeCap: lifetime } : {}) };
}

export function hasSpendCaps(caps: GoalSpendCaps | undefined): caps is GoalSpendCaps {
  return Boolean(caps && (caps.dailyCap || caps.lifetimeCap));
}

/** Largest whole number of days a daily budget can run inside the lifetime cap. */
export function maxDaysWithin(dailyBudget: number, caps: GoalSpendCaps): number | undefined {
  if (!caps.lifetimeCap || dailyBudget <= 0) return undefined;
  return Math.floor((caps.lifetimeCap + 1e-9) / dailyBudget);
}

/** One line for the run brief so the brain plans inside the caps on its first draft. */
export function spendCapsBriefText(caps: GoalSpendCaps | undefined, conversionTrackingVerified: boolean): string {
  const parts: string[] = [];
  if (hasSpendCaps(caps)) {
    const daily = caps.dailyCap ? `at most ${caps.dailyCap} per day` : '';
    const total = caps.lifetimeCap ? `at most ${caps.lifetimeCap} in total` : '';
    parts.push(
      `The operator's budget is the LIFETIME TOTAL for this goal (not a daily amount). Spend caps (enforced at plan check and by Ads at launch, goal currency): ${[daily, total].filter(Boolean).join(' and ')}. ` +
        `Derive plan.dailyBudget as total / durationDays (default ${DEFAULT_RUN_DAYS} days) and split it across cells; the sum of cell lifetimes (cell daily x days) must be <= the total cap, and dailyBudget <= the daily cap. ` +
        `Before allocating budgets, learn each candidate platform's real minimum for the objective you are considering: call ads.platform_minimums for it; if it reports none, web.search for the platform's own documentation, web.read the page (use find) and quote it. List what you learned in plan.minimums (checked against those tool results; a cell below a known minimum is refused). Do not use a number you did not get from a tool. ` +
        `If a minimum makes the total unworkable over the run, re-plan within the total (fewer days, a cheaper objective, or a single cell) and say so in plan.reasons; never raise the operator total. If a platform still rejects a cell later, pause only that cell.`
    );
  }
  parts.push(
    conversionTrackingVerified
      ? 'Measurement: the destination has verified conversion tracking, so any success metric is measurable.'
      : `Measurement: the destination has no verified conversion tracking, so choose plan.successMetric from ${UNTRACKED_METRICS.join(', ')} (${TRACKING_METRICS.join(', ')} would always read 0).`
  );
  return parts.join(' ');
}
