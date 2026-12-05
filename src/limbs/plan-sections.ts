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
  /**
   * Example refs plan.evidence may cite: context item refs (source:id) plus creative case ids
   * seen in this run (bare id and case:<id>). Built at validation time from the run record.
   */
  exampleIds?: readonly string[];
  /**
   * When set, every platform in the plan needs a plan.minimums entry backed by what this run's tools really returned:
   * the platform's own answer (ads.platform_minimums) or a page the run read (web.read) whose quote contains the number.
   */
  minimumsContext?: MinimumsContext;
}

export interface MinimumsContext {
  /** ads.platform_minimums answers by platform, including "this platform exposes none". */
  platformAnswers: Readonly<Record<string, { ok: boolean; code?: string; currency?: string; asOf?: string; endpoint?: string; fields?: Record<string, number> } | undefined>>;
  /** Cached platform minimums from platform_knowledge, keyed by platform. */
  platformKnowledge?: Readonly<Record<string, { minDailyBudget?: number; currency?: string } | undefined>>;
  /** Pages read with web.read this run, by url. */
  readPages: Readonly<Record<string, { retrievedAt: string; text: string } | undefined>>;
  /** True once web.search or web.read ran this run. */
  searched: boolean;
  /** Dated rates fetched with fx.rate this run, keyed 'FROM>TO'. */
  fxRates?: Readonly<Record<string, { rate: number; asOf: string; source: string } | undefined>>;
  /** Plan currency, so an API/quoted amount is compared in the same currency. */
  currency?: string;
}

export interface PlanMinimum {
  platform: SupportedPlanPlatform;
  /** Minimum daily budget per ad set in the plan currency; absent only when source is 'unavailable' or 'provisional_try_on_launch'. */
  minDailyBudget?: number;
  currency?: string;
  source: 'platform_api' | 'research' | 'unavailable' | 'provisional_try_on_launch';
  /** platform_api: the platform's own field name the number came from. */
  field?: string;
  /** research: the page read this run, a verbatim quote from it, and the amount as printed there. */
  url?: string;
  quote?: string;
  sourceAmount?: number;
  sourceCurrency?: string;
  /** Set by the checker from the tool result (never by the model). */
  asOf?: string;
  note?: string;
}
export const DEFAULT_PLAN_RULES: PlanRules = Object.freeze({ maxCommunities: PLAN_LOCKS.maxCommunities, maxScheduleDays: PLAN_LOCKS.maxScheduleDays });

export interface CheckedTargeting {
  communities?: string[];
  excludedCommunities?: string[];
  geolocations?: string[];
  excludedGeolocations?: string[];
  interests?: string[];
  keywords?: string[];
  excludedKeywords?: string[];
  locations?: string[];
  platforms?: string[];
  languages?: string[];
  gender?: 'FEMALE' | 'MALE';
  ageMin?: number;
  ageMax?: number;
  expandTargeting?: boolean;
  customAudienceIds?: string[];
  excludedCustomAudienceIds?: string[];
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
  /** Platform minimums the plan was checked against (each backed by a tool result from this run). */
  minimums?: PlanMinimum[];
  reasons: Record<string, string>;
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
  const allowed = new Set([
    'communities', 'excludedCommunities', 'geolocations', 'excludedGeolocations',
    'interests', 'keywords', 'excludedKeywords', 'locations', 'platforms', 'languages',
    'gender', 'ageMin', 'ageMax', 'expandTargeting', 'customAudienceIds', 'excludedCustomAudienceIds',
  ]);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) return { ok: false, reason: `targeting.${k} is not supported` };
  const fields: Array<['communities' | 'excludedCommunities' | 'geolocations' | 'excludedGeolocations' | 'interests' | 'keywords' | 'excludedKeywords' | 'locations' | 'platforms' | 'languages' | 'customAudienceIds' | 'excludedCustomAudienceIds', number, (s: string) => string | undefined]> = [
    ['communities', Math.min(rules.maxCommunities, PLAN_LOCKS.maxCommunities), (s) => {
      const name = s.replace(/^\/?r\//i, '');
      return /^t5_/i.test(name) || !SUBREDDIT.test(name) ? undefined : name;
    }],
    ['excludedCommunities', Math.min(rules.maxCommunities, PLAN_LOCKS.maxCommunities), (s) => {
      const name = s.replace(/^\/?r\//i, '');
      return /^t5_/i.test(name) || !SUBREDDIT.test(name) ? undefined : name;
    }],
    ['geolocations', PLAN_LOCKS.maxGeolocations, (s) => (/^[A-Za-z0-9_-]{2,64}$/.test(s) ? s.toUpperCase() : undefined)],
    ['excludedGeolocations', PLAN_LOCKS.maxGeolocations, (s) => (/^[A-Za-z0-9_-]{2,64}$/.test(s) ? s.toUpperCase() : undefined)],
    ['interests', PLAN_LOCKS.maxInterests, (s) => (s.length >= 1 && s.length <= 128 ? s : undefined)],
    ['keywords', PLAN_LOCKS.maxKeywords, (s) => (s.length >= 1 && s.length <= 128 ? s : undefined)],
    ['excludedKeywords', PLAN_LOCKS.maxKeywords, (s) => (s.length >= 1 && s.length <= 128 ? s : undefined)],
    ['locations', 2, (s) => (['FEED', 'COMMENTS_PAGE'].includes(s.toUpperCase()) ? s.toUpperCase() : undefined)],
    ['platforms', 8, (s) => {
      const upper = s.toUpperCase();
      if ((REDDIT_PLATFORMS as readonly string[]).includes(upper)) return upper;
      if (['REDDIT', 'META', 'FACEBOOK', 'INSTAGRAM', 'GOOGLE', 'MICROSOFT'].includes(upper)) return '__ignore__';
      return undefined;
    }],
    ['languages', REDDIT_LANGUAGES.length, (s) => ((REDDIT_LANGUAGES as readonly string[]).includes(s.toUpperCase()) ? s.toUpperCase() : undefined)],
    ['customAudienceIds', 100, (s) => (s.length >= 1 && s.length <= 128 ? s : undefined)],
    ['excludedCustomAudienceIds', 100, (s) => (s.length >= 1 && s.length <= 128 ? s : undefined)],
  ];
  const out: CheckedTargeting = {};
  for (const [key, max, item] of fields) {
    const r = stringList(raw[key], max, item, `targeting.${key}`);
    if (typeof r === 'string') return { ok: false, reason: r };
    if (r) out[key] = r;
  }
  if (raw.gender !== undefined) {
    const g = typeof raw.gender === 'string' ? raw.gender.trim().toUpperCase() : '';
    if (g !== 'FEMALE' && g !== 'MALE') return { ok: false, reason: 'targeting.gender must be FEMALE or MALE' };
    out.gender = g;
  }
  for (const ageKey of ['ageMin', 'ageMax'] as const) {
    if (raw[ageKey] !== undefined) {
      const v = raw[ageKey];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 18 || v > 65) {
        return { ok: false, reason: `targeting.${ageKey} must be an integer between 18 and 65` };
      }
      out[ageKey] = v;
    }
  }
  if (out.ageMin !== undefined && out.ageMax !== undefined && out.ageMin > out.ageMax) {
    return { ok: false, reason: 'targeting.ageMin must be <= targeting.ageMax' };
  }
  if (raw.expandTargeting !== undefined) {
    if (typeof raw.expandTargeting !== 'boolean') return { ok: false, reason: 'targeting.expandTargeting must be a boolean' };
    out.expandTargeting = raw.expandTargeting;
  }
  return { ok: true, targeting: Object.keys(out).length > 0 ? out : undefined };
}

export function checkPlan(raw: unknown, rules: PlanRules = DEFAULT_PLAN_RULES): { ok: true; plan?: CheckedPlan } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: true };
  if (!isRecord(raw)) return { ok: false, reason: 'plan must be an object' };
  const allowed = new Set(['platform', 'successMetric', 'successTarget', 'durationDays', 'dailyBudget', 'cells', 'evidence', 'confidence', 'minimums', 'reasons']);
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
    if (!Array.isArray(raw.cells) || raw.cells.length < 1 || raw.cells.length > 32) {
      return { ok: false, reason: 'plan.cells must be a non-empty list of {platform, dailyBudget} cells (at most 32, a request-size bound, not a product cap)' };
    }
    cells = [];
    for (const c of raw.cells) {
      if (!isRecord(c) || typeof c.platform !== 'string' || !(SUPPORTED_PLAN_PLATFORMS as readonly string[]).includes(c.platform)) {
        return { ok: false, reason: `each plan.cells entry needs platform (${SUPPORTED_PLAN_PLATFORMS.join(', ')}) and dailyBudget` };
      }
      if (typeof c.dailyBudget !== 'number' || !Number.isFinite(c.dailyBudget) || c.dailyBudget <= 0) {
        return { ok: false, reason: `plan.cells ${c.platform} dailyBudget must be a positive number in the goal currency` };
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
  let minimums: PlanMinimum[] | undefined;
  if (rules.minimumsContext) {
    const effectiveCells = cells ?? (dailyBudget !== undefined ? [{ platform: typedPlatform, dailyBudget }] : []);
    const checked = checkMinimums(raw.minimums, effectiveCells, grounding.confidence, rules.minimumsContext, raw.successMetric as SuccessMetric);
    if (!checked.ok) return checked;
    minimums = checked.minimums;
    for (const e of checked.evidence) if (grounding.evidence.length < 12) grounding.evidence.push(e);
  }
  const reasons: Record<string, string> = {};
  if (raw.reasons !== undefined) {
    if (!isRecord(raw.reasons)) return { ok: false, reason: 'plan.reasons must map a field to a short reason' };
    for (const [k, v] of Object.entries(raw.reasons).slice(0, 12)) {
      if (typeof v === 'string' && v.trim()) reasons[k.slice(0, 40)] = v.trim().slice(0, 600);
    }
  }
  return { ok: true, plan: { platform: typedPlatform, successMetric: raw.successMetric as SuccessMetric, ...(successTarget ? { successTarget } : {}), ...(durationDays ? { durationDays } : {}), ...(dailyBudget ? { dailyBudget } : {}), ...(cells && (cells.length > 1 || cells.some((c) => c.stage === 2)) ? { cells } : {}), ...(grounding.evidence.length ? { evidence: grounding.evidence } : {}), ...(grounding.confidence ? { confidence: grounding.confidence } : {}), ...(minimums?.length ? { minimums } : {}), reasons } };
}

/**
 * Invariant (not marketing logic): before budgets are allocated, each platform's minimum must be KNOWN from a tool
 * result of this run (the platform's own API answer, or a page the run read with a verbatim quote), or the run must
 * show it tried both and could not find one. A cell never runs below a known platform minimum.
 */
export function checkMinimums(
  rawMin: unknown,
  cells: ReadonlyArray<{ platform: SupportedPlanPlatform; dailyBudget: number }>,
  confidence: 'low' | 'medium' | 'high' | undefined,
  ctx: MinimumsContext,
  successMetric?: SuccessMetric | 'impressions' | 'reach'
): { ok: true; minimums: PlanMinimum[]; evidence: PlanEvidence[] } | { ok: false; reason: string } {
  const entries = Array.isArray(rawMin) ? rawMin : [];
  if (rawMin !== undefined && !Array.isArray(rawMin)) return { ok: false, reason: 'plan.minimums must be a list' };
  const out: PlanMinimum[] = [];
  const evidence: PlanEvidence[] = [];
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();
  for (const e of entries) {
    if (!isRecord(e) || typeof e.platform !== 'string' || !(SUPPORTED_PLAN_PLATFORMS as readonly string[]).includes(e.platform)) {
      return { ok: false, reason: 'each plan.minimums entry needs a platform' };
    }
    const platform = e.platform as SupportedPlanPlatform;
    if (out.some((m) => m.platform === platform)) return { ok: false, reason: `plan.minimums lists ${platform} twice` };
    const note = typeof e.note === 'string' ? e.note.trim().slice(0, 300) : undefined;
    if (e.source === 'platform_api') {
      const ans = ctx.platformAnswers[platform];
      if (!ans || ans.ok !== true || !ans.fields) return { ok: false, reason: `plan.minimums ${platform}: call ads.platform_minimums for ${platform} first; it has not returned a minimum in this run` };
      const amount = e.minDailyBudget;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return { ok: false, reason: `plan.minimums ${platform}: minDailyBudget must be a number taken from the ads.platform_minimums result` };
      const field = typeof e.field === 'string' ? e.field : undefined;
      const requiredMetaField =
        platform === 'meta'
          ? (successMetric === 'clicks' || successMetric === 'ctr' || successMetric === 'cpc') &&
            typeof ans.fields.min_daily_budget_high_freq === 'number'
            ? 'min_daily_budget_high_freq'
            : (successMetric === 'impressions' || successMetric === 'reach') &&
                typeof ans.fields.min_daily_budget_imp === 'number'
              ? 'min_daily_budget_imp'
              : undefined
          : undefined;
      if (requiredMetaField && field && field !== requiredMetaField) {
        return {
          ok: false,
          reason: `plan.minimums meta: ${successMetric} uses ${requiredMetaField} (${ans.fields[requiredMetaField]} ${ans.currency ?? ''}/day), not ${field}; update plan.minimums and reshape durationDays or objective so the cell clears it`,
        };
      }
      const effectiveField = field ?? requiredMetaField;
      const values = effectiveField ? (effectiveField in ans.fields ? [ans.fields[effectiveField]!] : []) : Object.values(ans.fields);
      const mismatch = !!(ctx.currency && ans.currency && ctx.currency.toUpperCase() !== ans.currency.toUpperCase());
      const fx = mismatch ? ctx.fxRates?.[`${ans.currency!.toUpperCase()}>${ctx.currency!.toUpperCase()}`] : undefined;
      if (mismatch && !fx) {
        return { ok: false, reason: `plan.minimums ${platform}: the platform reported ${ans.currency} but the goal currency is ${ctx.currency}; get a dated rate with fx.rate (from ${ans.currency} to ${ctx.currency}) and list the converted figure` };
      }
      const rate = fx?.rate ?? 1;
      if (!values.some((v) => Math.abs(v * rate - amount) <= (mismatch ? 0.01 : 0.005))) {
        return { ok: false, reason: `plan.minimums ${platform}: ${amount} is not one of the values ads.platform_minimums returned${mismatch ? ` converted at the fx.rate ${rate}` : ''} (${Object.entries(ans.fields).map(([k, v]) => `${k}=${v}`).join(', ')}); copy the field for your objective exactly` };
      }
      out.push({ platform, minDailyBudget: amount, ...((mismatch ? ctx.currency : ans.currency) ? { currency: (mismatch ? ctx.currency : ans.currency)! } : {}), ...(mismatch ? { sourceCurrency: ans.currency! } : {}), source: 'platform_api', ...(field ? { field } : {}), ...(ans.asOf ? { asOf: ans.asOf } : {}), ...(note ? { note } : {}) });
      evidence.push({ decision: 'budget', source: 'metrics', ref: `ads.platform_minimums:${platform}`, note: `${platform} reports a minimum of ${mismatch ? `${ctx.currency} ${amount} (converted from ${ans.currency} at ${fx!.rate}, ${fx!.source}, ${fx!.asOf.slice(0, 10)})` : `${ans.currency ?? ''} ${amount}`}/day per ad set${field ? ` (${field})` : ''} via ${ans.endpoint ?? 'its API'}, ${ans.asOf ?? 'this run'}` });
    } else if (e.source === 'research') {
      const url = typeof e.url === 'string' ? e.url : '';
      const page = ctx.readPages[url];
      if (!page) return { ok: false, reason: `plan.minimums ${platform}: read ${url || 'the source page'} with web.read in this run before citing it` };
      const quote = typeof e.quote === 'string' ? e.quote.trim() : '';
      if (quote.length < 8 || !norm(page.text).includes(norm(quote))) return { ok: false, reason: `plan.minimums ${platform}: the quote is not verbatim text on the page you read; copy it from the web.read excerpt` };
      const sourceAmount = e.sourceAmount;
      if (typeof sourceAmount !== 'number' || !Number.isFinite(sourceAmount) || sourceAmount < 0) return { ok: false, reason: `plan.minimums ${platform}: sourceAmount must be the number as printed in the quote` };
      const printed = [String(sourceAmount), sourceAmount.toFixed(2)];
      if (!printed.some((p) => quote.includes(p))) return { ok: false, reason: `plan.minimums ${platform}: the quote does not contain ${sourceAmount}` };
      const amount = e.minDailyBudget;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return { ok: false, reason: `plan.minimums ${platform}: minDailyBudget must be a number in the goal currency` };
      const sourceCurrency = typeof e.sourceCurrency === 'string' ? e.sourceCurrency.toUpperCase().slice(0, 3) : undefined;
      if ((!sourceCurrency || sourceCurrency === (ctx.currency ?? '').toUpperCase()) && Math.abs(amount - sourceAmount) > 0.005) {
        return { ok: false, reason: `plan.minimums ${platform}: minDailyBudget ${amount} differs from the quoted ${sourceAmount}; if the source uses another currency set sourceCurrency and say how you converted in note` };
      }
      if (sourceCurrency && sourceCurrency !== (ctx.currency ?? sourceCurrency).toUpperCase() && !note) return { ok: false, reason: `plan.minimums ${platform}: explain the ${sourceCurrency} to ${ctx.currency} conversion in note` };
      out.push({ platform, minDailyBudget: amount, ...(ctx.currency ? { currency: ctx.currency } : {}), source: 'research', url, quote: quote.slice(0, 300), sourceAmount, ...(sourceCurrency ? { sourceCurrency } : {}), asOf: page.retrievedAt, ...(note ? { note } : {}) });
      evidence.push({ decision: 'budget', source: 'research', ref: url, note: `"${quote.slice(0, 160)}" (read ${page.retrievedAt.slice(0, 10)})` });
    } else if (e.source === 'unavailable') {
      const ans = ctx.platformAnswers[platform];
      if (!ans) return { ok: false, reason: `plan.minimums ${platform}: ask ads.platform_minimums for ${platform} before saying a minimum is unavailable` };
      if (ans.ok) return { ok: false, reason: `plan.minimums ${platform}: the platform did report minimums; use source platform_api` };
      // Reject 'unavailable' for connected platforms whose API returned not_exposed_by_platform_api or provider_error
      if (ans.code === 'not_exposed_by_platform_api' || ans.code === 'provider_error') {
        return { ok: false, reason: `plan.minimums ${platform}: the platform is connected but ads.platform_minimums returned ${ans.code}; use source provisional_try_on_launch to keep this platform in the plan and verify the minimum at launch, not unavailable` };
      }
      if (!ctx.searched) return { ok: false, reason: `plan.minimums ${platform}: the platform API gave none; search the web and read the platform's documentation (web.search, web.read) before saying it is unavailable` };
      if (confidence === 'high') return { ok: false, reason: `plan.minimums ${platform}: with no known minimum the plan confidence cannot be high` };
      if (!note) return { ok: false, reason: `plan.minimums ${platform}: say what you tried and why no minimum could be found (note)` };
      out.push({ platform, source: 'unavailable', note });
    } else if (e.source === 'provisional_try_on_launch') {
      const ans = ctx.platformAnswers[platform];
      if (!ans) {
        return { ok: false, reason: `plan.minimums ${platform}: call ads.platform_minimums for ${platform} before marking it provisional_try_on_launch` };
      }
      if (ans.ok) {
        return { ok: false, reason: `plan.minimums ${platform}: the platform did report minimums; use source platform_api` };
      }
      // Accept provisional_try_on_launch when the API doesn't expose minimums or had a provider error
      if (ans.code !== 'not_exposed_by_platform_api' && ans.code !== 'provider_error') {
        return { ok: false, reason: `plan.minimums ${platform}: provisional_try_on_launch requires ads.platform_minimums to return not_exposed_by_platform_api or provider_error; it returned ${ans.code ?? 'no code'}` };
      }
      const cached = ctx.platformKnowledge?.[platform];
      if (cached && typeof cached.minDailyBudget === 'number' && Number.isFinite(cached.minDailyBudget)) {
        return { ok: false, reason: `plan.minimums ${platform}: platform_knowledge already has a cached floor; use that floor instead of provisional_try_on_launch` };
      }
      if (!note) {
        return { ok: false, reason: `plan.minimums ${platform}: explain why the minimum is provisional and will be verified on launch (note)` };
      }
      out.push({ platform, source: 'provisional_try_on_launch', note });
    } else {
      return { ok: false, reason: `plan.minimums ${platform}: source must be platform_api, research, unavailable, or provisional_try_on_launch` };
    }
  }
  for (const platform of new Set(cells.map((c) => c.platform))) {
    const m = out.find((x) => x.platform === platform);
    if (!m) {
      return { ok: false, reason: `plan.minimums is required for ${platform}: call ads.platform_minimums for it (and, if it reports none, web.search + web.read the platform's own documentation), then list its minimum before allocating its budget` };
    }
    if (m.minDailyBudget !== undefined) {
      for (const c of cells.filter((x) => x.platform === platform)) {
        if (c.dailyBudget + 1e-9 < m.minDailyBudget) {
          return { ok: false, reason: `plan.cells ${platform} dailyBudget ${c.dailyBudget} is below that platform's reported minimum ${m.minDailyBudget}/day per ad set; re-plan within the total (fewer days so the daily share rises, a cheaper objective, or a single cell) and explain on the card` };
        }
      }
    }
  }
  return { ok: true, minimums: out, evidence };
}

function capsText(caps: GoalSpendCaps): string {
  return [caps.dailyCap ? `${caps.dailyCap}/day` : '', caps.lifetimeCap ? `${caps.lifetimeCap} total` : ''].filter(Boolean).join(' and ');
}

/** Max length of a plan.evidence decision title shown on the card. */
export const EVIDENCE_DECISION_MAX = 80;

/** Trim to max chars, cutting on a word boundary and adding an ellipsis. */
export function clipAtWordBoundary(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  const minKeep = Math.min(24, Math.floor(max / 2));
  const base = (sp >= minKeep ? cut.slice(0, sp) : cut).replace(/[,:;.-]+$/u, '').trimEnd();
  return `${base}…`;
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
      if (e.decision.trim().length > EVIDENCE_DECISION_MAX) {
        return { ok: false, reason: `plan.evidence decision "${clipAtWordBoundary(e.decision, 40)}" is ${e.decision.trim().length} characters; it is a card title, so write it as a short whole phrase of at most ${EVIDENCE_DECISION_MAX} characters and put the detail in note` };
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
      evidence.push({ decision: e.decision.trim(), source: e.source, ref: ref.slice(0, 120), ...(typeof e.note === 'string' && e.note.trim() ? { note: clipAtWordBoundary(e.note, 300) } : {}) });
    }
  }
  if (evidence.length === 0 && confidence !== undefined && confidence !== 'low') {
    return { ok: false, reason: 'plan.confidence must be low when plan.evidence cites no example or research; research first, or say confidence is low' };
  }
  return { ok: true, evidence, ...(confidence ? { confidence: confidence as 'low' | 'medium' | 'high' } : evidence.length === 0 ? { confidence: 'low' as const } : {}) };
}
