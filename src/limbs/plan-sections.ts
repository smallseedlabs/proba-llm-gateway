import { DEFAULT_RUN_DAYS, TRACKING_METRICS, UNTRACKED_METRICS, hasSpendCaps, maxDaysWithin, type GoalSpendCaps } from './plan-fit.js';

/**
 * Plan sections the brain may attach to its creative.draft_post card, so the operator approves ONE plan
 * card (copy + targeting + success metric + schedule) and can override any part. Every default carries a
 * plain "why" so the card reads "chose X because Y". Shapes match the Ads domain (official Reddit Create
 * Ad Group targeting: subreddit NAMES, not t5_ ids). Platform is reddit only (the only adapter).
 */

export const PLAN_LOCKS = Object.freeze({ maxCommunities: 25, maxInterests: 20, maxKeywords: 50, maxGeolocations: 50, maxScheduleDays: 90 });

export const SUCCESS_METRICS = ['clicks', 'ctr', 'cpc', 'landing_page_views', 'signups', 'conversions'] as const;
export type SuccessMetric = (typeof SUCCESS_METRICS)[number];

const REDDIT_PLATFORMS = ['ALL', 'DESKTOP', 'MOBILE_NATIVE', 'MOBILE_WEB'] as const;
const REDDIT_LANGUAGES = ['AR', 'CS', 'DA', 'DE', 'EL', 'EN', 'ES', 'FI', 'FR', 'HU', 'IT', 'JA', 'KO', 'NL', 'NO', 'PL', 'PT', 'RO', 'SV', 'VI', 'ZH'] as const;

export interface PlanRules {
  maxCommunities: number;
  maxScheduleDays: number;
  /** Per-goal spend caps Ads enforces at launch; when set, the plan must carry a dailyBudget that fits them. */
  spendCaps?: GoalSpendCaps;
  /** True only when the destination has verified conversion tracking (pixel / conversion events). */
  conversionTrackingVerified?: boolean;
  /** Accepted research finding ids for this goal: the only research refs plan.evidence may cite. */
  researchFindingIds?: readonly string[];
  /** Context item refs (source:id) present in this run: the only example refs plan.evidence may cite. */
  exampleIds?: readonly string[];
}
export const DEFAULT_PLAN_RULES: PlanRules = Object.freeze({ maxCommunities: PLAN_LOCKS.maxCommunities, maxScheduleDays: PLAN_LOCKS.maxScheduleDays });

export interface CheckedTargeting {
  communities?: string[];
  geolocations?: string[];
  interests?: string[];
  keywords?: string[];
  platforms?: string[];
  languages?: string[];
}

export const SUPPORTED_PLAN_PLATFORMS = ['reddit', 'meta'] as const;
export type SupportedPlanPlatform = (typeof SUPPORTED_PLAN_PLATFORMS)[number];

export interface CheckedPlan {
  platform: SupportedPlanPlatform;
  successMetric: SuccessMetric;
  /** Target value of the success metric over the run (e.g. 200 clicks, 1.2 ctr %). */
  successTarget?: number;
  durationDays?: number;
  /** Daily budget the plan runs at (goal currency); required when spend caps are configured. */
  dailyBudget?: number;
  /** One test cell per platform; their daily budgets sum to dailyBudget. Absent = one cell on platform. */
  cells?: Array<{ platform: SupportedPlanPlatform; dailyBudget: number; stage?: 2 }>;
  /** Which examples / research / metrics drove each decision (shown on the card). */
  evidence?: PlanEvidence[];
  /** The brain's confidence in the plan; low when it had no relevant examples. */
  confidence?: 'low' | 'medium' | 'high';
  reasons: Record<string, string>;
}

/** Each platform cell needs at least this much per day to learn anything (mirrors Ads planner MIN_CELL_DAILY_BUDGET). */
/**
 * Technical platform floors in GBP (not a marketing recommendation).
 * Meta: GET act_/{id}/minimum_budgets, FX of $1 / $5 / $40 (Hostli snapshot, 17 Aug 2026).
 * Reddit: Ads Get Started — daily budget must be $5 or greater (~£5 in a GBP account).
 */
export const PLATFORM_MIN_DAILY = {
  meta: { impressions: 0.75, video_views: 0.75, clicks: 3.72, conversions: 29.76 },
  reddit: { impressions: 5, video_views: 5, clicks: 5, conversions: 5 },
} as const;
/** Lowest Meta floor; used only as an absolute lower bound. Prefer platformMinDaily(platform, metric). */
export const PLAN_MIN_CELL_DAILY = PLATFORM_MIN_DAILY.meta.impressions;

export function platformMinDaily(platform: string, successMetric?: string): number {
  const floors = platform === 'reddit' ? PLATFORM_MIN_DAILY.reddit : PLATFORM_MIN_DAILY.meta;
  if (successMetric && /conversion|signup|purchase|lead/i.test(successMetric)) return floors.conversions;
  if (successMetric && /click|ctr|cpc|landing_page_view|traffic/i.test(successMetric)) return floors.clicks;
  if (successMetric && /video|view|impression|reach|aware/i.test(successMetric)) return floors.video_views;
  return floors.impressions;
}

export interface PlanEvidence {
  decision: string;
  source: 'example' | 'research' | 'metrics';
  ref: string;
  note?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function stringList(v: unknown, max: number, item: (s: string) => string | undefined, label: string): string[] | string | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > max) return `${label} must be a list of at most ${max}`;
  const out: string[] = [];
  for (const raw of v) {
    if (typeof raw !== 'string') return `${label} must contain text`;
    const trimmed = raw.trim();
    const s = item(trimmed);
    if (s === '__ignore__') continue;
    if (!s) return `${label} has an invalid entry "${String(raw).slice(0, 40)}"`;
    if (!out.includes(s)) out.push(s);
  }
  return out.length > 0 ? out : undefined;
}

const SUBREDDIT = /^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/;

export function checkTargeting(raw: unknown, rules: PlanRules = DEFAULT_PLAN_RULES): { ok: true; targeting?: CheckedTargeting } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: true };
  if (!isRecord(raw)) return { ok: false, reason: 'targeting must be an object' };
  const allowed = new Set(['communities', 'geolocations', 'interests', 'keywords', 'platforms', 'languages']);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) return { ok: false, reason: `targeting.${k} is not supported` };
  const fields: Array<[keyof CheckedTargeting, number, (s: string) => string | undefined]> = [
    ['communities', Math.min(rules.maxCommunities, PLAN_LOCKS.maxCommunities), (s) => {
      const name = s.replace(/^\/?r\//i, '');
      return /^t5_/i.test(name) || !SUBREDDIT.test(name) ? undefined : name;
    }],
    ['geolocations', PLAN_LOCKS.maxGeolocations, (s) => (/^[A-Za-z0-9_-]{2,64}$/.test(s) ? s.toUpperCase() : undefined)],
    ['interests', PLAN_LOCKS.maxInterests, (s) => (s.length >= 1 && s.length <= 128 ? s : undefined)],
    ['keywords', PLAN_LOCKS.maxKeywords, (s) => (s.length >= 1 && s.length <= 128 ? s : undefined)],
    ['platforms', 8, (s) => {
      const upper = s.toUpperCase();
      if ((REDDIT_PLATFORMS as readonly string[]).includes(upper)) return upper;
      if (['REDDIT', 'META', 'FACEBOOK', 'INSTAGRAM', 'GOOGLE', 'MICROSOFT'].includes(upper)) return '__ignore__';
      return undefined;
    }],
    ['languages', REDDIT_LANGUAGES.length, (s) => ((REDDIT_LANGUAGES as readonly string[]).includes(s.toUpperCase()) ? s.toUpperCase() : undefined)],
  ];
  const out: CheckedTargeting = {};
  for (const [key, max, item] of fields) {
    const r = stringList(raw[key], max, item, `targeting.${key}`);
    if (typeof r === 'string') return { ok: false, reason: r };
    if (r) out[key] = r;
  }
  return { ok: true, targeting: Object.keys(out).length > 0 ? out : undefined };
}

export function checkPlan(raw: unknown, rules: PlanRules = DEFAULT_PLAN_RULES): { ok: true; plan?: CheckedPlan } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: true };
  if (!isRecord(raw)) return { ok: false, reason: 'plan must be an object' };
  const allowed = new Set(['platform', 'successMetric', 'successTarget', 'durationDays', 'dailyBudget', 'cells', 'evidence', 'confidence', 'reasons']);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) return { ok: false, reason: `plan.${k} is not supported` };
  const platform = raw.platform ?? 'reddit';
  if (typeof platform !== 'string' || !(SUPPORTED_PLAN_PLATFORMS as readonly string[]).includes(platform)) {
    return { ok: false, reason: `plan.platform must be one of ${SUPPORTED_PLAN_PLATFORMS.join(', ')}` };
  }
  const typedPlatform = platform as SupportedPlanPlatform;
  if (typeof raw.successMetric !== 'string' || !(SUCCESS_METRICS as readonly string[]).includes(raw.successMetric)) {
    return { ok: false, reason: `plan.successMetric must be one of ${SUCCESS_METRICS.join(', ')}` };
  }
  if (TRACKING_METRICS.includes(raw.successMetric) && rules.conversionTrackingVerified !== true) {
    return {
      ok: false,
      reason: `plan.successMetric ${raw.successMetric} needs verified conversion tracking on the destination, which this goal does not have, so it would always read 0; choose ${UNTRACKED_METRICS.join(', ')}`,
    };
  }
  let successTarget: number | undefined;
  if (raw.successTarget !== undefined) {
    if (typeof raw.successTarget !== 'number' || !Number.isFinite(raw.successTarget) || raw.successTarget <= 0) return { ok: false, reason: 'plan.successTarget must be a positive number' };
    successTarget = raw.successTarget;
  }
  let durationDays: number | undefined;
  const maxDays = Math.min(rules.maxScheduleDays, PLAN_LOCKS.maxScheduleDays);
  if (raw.durationDays !== undefined) {
    if (typeof raw.durationDays !== 'number' || !Number.isInteger(raw.durationDays) || raw.durationDays < 1 || raw.durationDays > maxDays) {
      return { ok: false, reason: `plan.durationDays must be a whole number from 1 to ${maxDays}` };
    }
    durationDays = raw.durationDays;
  }
  let dailyBudget: number | undefined;
  if (raw.dailyBudget !== undefined) {
    if (typeof raw.dailyBudget !== 'number' || !Number.isFinite(raw.dailyBudget) || raw.dailyBudget <= 0) {
      return { ok: false, reason: 'plan.dailyBudget must be a positive number in the goal currency' };
    }
    dailyBudget = raw.dailyBudget;
  }
  let cells: CheckedPlan['cells'];
  if (raw.cells !== undefined) {
    if (!Array.isArray(raw.cells) || raw.cells.length < 1 || raw.cells.length > 4) {
      return { ok: false, reason: 'plan.cells must list 1-4 {platform, dailyBudget} cells, one per platform' };
    }
    cells = [];
    for (const c of raw.cells) {
      if (!isRecord(c) || typeof c.platform !== 'string' || !(SUPPORTED_PLAN_PLATFORMS as readonly string[]).includes(c.platform)) {
        return { ok: false, reason: `each plan.cells entry needs platform (${SUPPORTED_PLAN_PLATFORMS.join(', ')}) and dailyBudget` };
      }
      if (cells.some((x) => x.platform === c.platform)) return { ok: false, reason: `plan.cells lists ${c.platform} twice; use one cell per platform` };
      const floor = platformMinDaily(c.platform, typeof raw.successMetric === 'string' ? raw.successMetric : undefined);
      if (typeof c.dailyBudget !== 'number' || !Number.isFinite(c.dailyBudget) || c.dailyBudget < floor - 1e-9) {
        return { ok: false, reason: `plan.cells ${c.platform} dailyBudget must be at least ${floor}/day (platform minimum for this objective); drop that cell or use fewer days so the lifetime still fits the goal total` };
      }
      if (c.stage !== undefined && c.stage !== 1 && c.stage !== 2) return { ok: false, reason: 'plan.cells stage must be 1 (launch now) or 2 (staged: launched on an approved expansion)' };
      cells.push({ platform: c.platform as SupportedPlanPlatform, dailyBudget: c.dailyBudget, ...(c.stage === 2 ? { stage: 2 as const } : {}) });
    }
    const sum = Number(cells.reduce((a, c) => a + c.dailyBudget, 0).toFixed(2));
    if (dailyBudget === undefined) dailyBudget = sum;
    if (Math.abs(sum - dailyBudget) > 0.005) {
      return { ok: false, reason: `plan.cells daily budgets sum to ${sum} but plan.dailyBudget is ${dailyBudget}; make dailyBudget the total of the cells` };
    }
    if (!cells.some((c) => c.platform === typedPlatform && c.stage !== 2)) {
      return { ok: false, reason: 'plan.platform must be a stage-1 plan.cells platform (the primary cell launched now)' };
    }
  }
  if (hasSpendCaps(rules.spendCaps)) {
    const caps = rules.spendCaps;
    if (dailyBudget === undefined) {
      return { ok: false, reason: `plan.dailyBudget is required: spend caps are ${capsText(caps)} per goal; pick a daily budget inside them` };
    }
    if (caps.dailyCap && dailyBudget > caps.dailyCap + 1e-9) {
      return { ok: false, reason: `plan.dailyBudget ${dailyBudget} is above the daily cap ${caps.dailyCap}; Ads would refuse the launch. Use ${caps.dailyCap} or less` };
    }
    const days = durationDays ?? DEFAULT_RUN_DAYS;
    if (caps.lifetimeCap && dailyBudget * days > caps.lifetimeCap + 1e-9) {
      const maxDays = maxDaysWithin(dailyBudget, caps) ?? 0;
      return {
        ok: false,
        reason:
          `plan total ${Number((dailyBudget * days).toFixed(2))} (dailyBudget ${dailyBudget} x ${days} days) is above the total cap ${caps.lifetimeCap}; Ads would refuse the launch. ` +
          (maxDays >= 1 ? `Use durationDays <= ${maxDays} or a lower dailyBudget` : 'Use a lower dailyBudget'),
      };
    }
  }
  const grounding = checkGrounding(raw.evidence, raw.confidence, rules.researchFindingIds, rules.exampleIds);
  if (!grounding.ok) return grounding;
  const reasons: Record<string, string> = {};
  if (raw.reasons !== undefined) {
    if (!isRecord(raw.reasons)) return { ok: false, reason: 'plan.reasons must map a field to a short reason' };
    for (const [k, v] of Object.entries(raw.reasons).slice(0, 12)) {
      if (typeof v === 'string' && v.trim()) reasons[k.slice(0, 40)] = v.trim().slice(0, 300);
    }
  }
  return { ok: true, plan: { platform: typedPlatform, successMetric: raw.successMetric as SuccessMetric, ...(successTarget ? { successTarget } : {}), ...(durationDays ? { durationDays } : {}), ...(dailyBudget ? { dailyBudget } : {}), ...(cells && (cells.length > 1 || cells.some((c) => c.stage === 2)) ? { cells } : {}), ...(grounding.evidence.length ? { evidence: grounding.evidence } : {}), ...(grounding.confidence ? { confidence: grounding.confidence } : {}), reasons } };
}

function capsText(caps: GoalSpendCaps): string {
  return [caps.dailyCap ? `${caps.dailyCap}/day` : '', caps.lifetimeCap ? `${caps.lifetimeCap} total` : ''].filter(Boolean).join(' and ');
}

/**
 * Grounding invariant (not a marketing rule): research refs must be accepted findings of this goal and example refs
 * must be examples present in this run's context; a plan with no evidence at all must say its confidence is low.
 */
function checkGrounding(
  rawEvidence: unknown,
  rawConfidence: unknown,
  findingIds: readonly string[] | undefined,
  exampleIds: readonly string[] | undefined
): { ok: true; evidence: PlanEvidence[]; confidence?: 'low' | 'medium' | 'high' } | { ok: false; reason: string } {
  const confidence = rawConfidence === undefined ? undefined : rawConfidence;
  if (confidence !== undefined && confidence !== 'low' && confidence !== 'medium' && confidence !== 'high') {
    return { ok: false, reason: 'plan.confidence must be low, medium or high' };
  }
  const evidence: PlanEvidence[] = [];
  if (rawEvidence !== undefined) {
    if (!Array.isArray(rawEvidence) || rawEvidence.length > 12) return { ok: false, reason: 'plan.evidence must be a list of at most 12 {decision, source, ref, note}' };
    for (const e of rawEvidence) {
      if (!isRecord(e) || typeof e.decision !== 'string' || !e.decision.trim() || typeof e.ref !== 'string' || !e.ref.trim()) {
        return { ok: false, reason: 'each plan.evidence entry needs decision, source (example|research|metrics) and ref' };
      }
      if (e.source !== 'example' && e.source !== 'research' && e.source !== 'metrics') {
        return { ok: false, reason: 'plan.evidence source must be example, research or metrics' };
      }
      const ref = e.ref.trim();
      if (e.source === 'research' && findingIds && !findingIds.includes(ref)) {
        return { ok: false, reason: `plan.evidence cites research ${ref.slice(0, 40)}, which is not an accepted finding for this goal; cite an accepted finding id` };
      }
      if (e.source === 'example' && exampleIds && !exampleIds.includes(ref)) {
        return { ok: false, reason: `plan.evidence cites example ${ref.slice(0, 40)}, which is not in this run's context; cite an example id from the context or drop it` };
      }
      evidence.push({ decision: e.decision.trim().slice(0, 40), source: e.source, ref: ref.slice(0, 120), ...(typeof e.note === 'string' && e.note.trim() ? { note: e.note.trim().slice(0, 200) } : {}) });
    }
  }
  if (evidence.length === 0 && confidence !== undefined && confidence !== 'low') {
    return { ok: false, reason: 'plan.confidence must be low when plan.evidence cites no example or research; research first, or say confidence is low' };
  }
  return { ok: true, evidence, ...(confidence ? { confidence: confidence as 'low' | 'medium' | 'high' } : evidence.length === 0 ? { confidence: 'low' as const } : {}) };
}
