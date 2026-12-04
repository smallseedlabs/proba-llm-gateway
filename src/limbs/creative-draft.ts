/**
 * Checks for a model-drafted Reddit post (`creative.draft_post`). The brain may DRAFT copy; it never
 * saves or launches it. Hub shows the draft as a guardrail card, and only the operator's approve (with
 * optional edits) writes goals.approved_creative. These checks run before the card is shown:
 *   - length within the code lock and any tighter operator guardrail;
 *   - no banned phrases (code list plus operator additions; operators can add, never remove);
 *   - claim-like copy (stats, money, superlatives) must cite findings from the ACCEPTED research artifact;
 *   - any URL in the copy must be on the operator-entered landing page host. The landing URL attached to
 *     the draft is always the Hub userSuppliedInput URL; nothing is defaulted or invented.
 */

import { normalizeLandingPageUrl } from '../research/input.js';
import { checkCreativeCraft, hasOfferLanguage } from './creative-craft.js';
import { checkPlan, checkTargeting, DEFAULT_PLAN_RULES, type CheckedPlan, type CheckedTargeting, type PlanRules } from './plan-sections.js';

/** Code locks. Reddit headline max is 300; body is locked well under Reddit's 40k so drafts stay ad-sized. */
export const CREATIVE_LOCKS = Object.freeze({ maxHeadlineChars: 300, maxBodyChars: 10_000, maxClaims: 10 });

/** Always refused, whatever the guardrails say (Reddit ad policy and plain honesty). Case-insensitive. */
export const LOCKED_BANNED_PHRASES: readonly string[] = Object.freeze([
  'guarantee',
  'guaranteed',
  'risk-free',
  'risk free',
  '100%',
  '#1',
  'no. 1',
  'number one',
  'best in the world',
  'clinically proven',
  'scientifically proven',
  'miracle',
  'cure',
  'cures',
  'get rich',
  'free money',
]);

export interface CreativeRules {
  maxHeadlineChars: number;
  maxBodyChars: number;
  /** Code list plus operator additions. */
  bannedPhrases: readonly string[];
}

export const DEFAULT_CREATIVE_RULES: CreativeRules = Object.freeze({
  maxHeadlineChars: CREATIVE_LOCKS.maxHeadlineChars,
  maxBodyChars: CREATIVE_LOCKS.maxBodyChars,
  bannedPhrases: LOCKED_BANNED_PHRASES,
});

export interface DraftVariant {
  platform: 'meta' | 'reddit';
  headline: string;
  body: string;
  ctaType?: NonNullable<CheckedDraft['ctaType']>;
}

export interface DraftClaim {
  text: string;
  findingId: string;
}

export interface CheckedDraft {
  type: 'TEXT';
  headline: string;
  body: string;
  landingPageUrl: string;
  /** Validated image from the operator's landing page (accepted img-* research source). */
  imageUrl?: string;
  /** Where the image that will be sent comes from, so the card and rationale name the real one. */
  imageSource?: 'landing_page' | 'generated';
  /** How the image was chosen (reuse-first), recorded on the run. */
  imageDecision?: { choice: 'reused_asset' | 'page_image' | 'generated'; assetId?: string; reason: string };
  /** Optional HTTPS video URL for Meta/Reddit video ads. */
  videoUrl?: string;
  /** Call-to-action button for visual/Meta/Reddit ads. */
  ctaType?: 'LEARN_MORE' | 'WATCH_NOW' | 'VIEW_MORE' | 'SIGN_UP' | 'SHOP_NOW' | 'GET_QUOTE' | 'DOWNLOAD' | 'SUBSCRIBE' | 'APPLY_NOW';
  /** Short creative art-direction note describing the visual composition. */
  visualBrief?: string;
  claims: DraftClaim[];
  /** Platform-native copy for every other platform in the plan; the top-level headline/body is plan.platform's. */
  variants?: DraftVariant[];
  rationale?: string;
  researchArtifactId: string;
  researchVersion: number;
  /** Proposed targeting; saved as goals.approved_targeting when the operator approves the plan card. */
  targeting?: CheckedTargeting;
  /** Success metric, platform and duration, each with the reason it was chosen. */
  plan?: CheckedPlan;
}

export type DraftCheck =
  | { ok: true; draft: CheckedDraft }
  | { ok: false; code: 'creative_invalid' | 'research_not_accepted' | 'user_input'; reason: string };

export interface DraftCheckInput {
  userLandingPageUrl: string | undefined;
  /** Accepted research for this goal/thread and landing URL; undefined when none is accepted. */
  research?: {
    artifactId: string;
    version: number;
    findingIds: readonly string[];
    brandNames?: readonly string[];
    imageUrls?: readonly string[];
  };
  rules?: CreativeRules;
  planRules?: PlanRules;
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function phraseHit(text: string, phrase: string): boolean {
  const p = phrase.trim().toLowerCase();
  if (!p) return false;
  const lower = text.toLowerCase();
  // Word boundaries only where the phrase starts/ends with a word character ("#1", "100%" match as written).
  const start = /^\w/.test(p) ? '\\b' : '';
  const end = /\w$/.test(p) ? '\\b' : '';
  return new RegExp(`${start}${escapeRe(p)}${end}`, 'i').test(lower);
}

/** Copy that asserts a fact a reader could check: percentages, money, multipliers, counts of people, superlatives. */
const CLAIM_PATTERNS: readonly RegExp[] = [
  /\d+(?:[.,]\d+)?\s*%/,
  /[$£€¥]\s*\d/,
  /\d+(?:[.,]\d+)?\s*(?:usd|gbp|eur|dollars|pounds|euros)\b/i,
  /\b\d+(?:[.,]\d+)?\s*x\b/i,
  /\b\d[\d,.]*\s*\+?\s*(?:k\s+)?(?:customers|users|people|buyers|reviews|downloads|members|teams|companies|sold)\b/i,
  /\b(?:best|fastest|cheapest|lowest|highest|leading|top-rated|award-winning|most popular|world's|proven|certified|official)\b/i,
];

/** Rationale text that promises an image the draft does not carry yet ("will generate a vertical cover"). */
const PROMISED_IMAGE = /\b(?:will|i'll|i will|going to|plan to|then)\s+(?:also\s+)?(?:generate|create|make|design|produce|render)\b[^.]{0,80}\b(?:image|cover|visual|thumbnail|photo|picture|artwork|graphic)s?\b/i;

export function promisesNewImage(text: string): boolean {
  return PROMISED_IMAGE.test(text);
}

export function hasClaimLanguage(text: string): boolean {
  return CLAIM_PATTERNS.some((re) => re.test(text));
}

const URL_RE = /\bhttps?:\/\/[^\s<>()"']+|\bwww\.[^\s<>()"']+/gi;

function urlsIn(text: string): string[] {
  return text.match(URL_RE) ?? [];
}

function hostOf(value: string): string | undefined {
  try {
    return new URL(value.startsWith('www.') ? `https://${value}` : value).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ALLOWED_CTA_TYPES = new Set(['LEARN_MORE', 'WATCH_NOW', 'VIEW_MORE', 'SIGN_UP', 'SHOP_NOW', 'GET_QUOTE', 'DOWNLOAD', 'SUBSCRIBE', 'APPLY_NOW']);

/**
 * Per-platform copy. Invariants only: every platform the plan runs on has its own copy (never one creative cloned across
 * platforms), and each variant meets the same limits as the primary copy (banned phrases, own-domain URLs, cited claims and
 * offers, headline length, no mid-sentence ending). Whether the copy is GOOD for that platform is the critique pass's call.
 */
function checkVariants(
  raw: unknown,
  ctx: { primaryPlatform: string | undefined; cellPlatforms: readonly string[]; rules: CreativeRules; userHost: string | undefined; claimed: boolean }
): { ok: true; variants: DraftVariant[] } | { ok: false; reason: string } {
  const list = raw === undefined ? [] : raw;
  if (!Array.isArray(list) || list.length > 3) return { ok: false, reason: 'variants must be an array of at most 3 {platform, headline, body, ctaType?}' };
  const out: DraftVariant[] = [];
  for (const v of list) {
    if (!isRecord(v) || (v.platform !== 'meta' && v.platform !== 'reddit') || typeof v.headline !== 'string' || typeof v.body !== 'string') {
      return { ok: false, reason: 'each variant needs platform (meta|reddit), headline and body' };
    }
    const platform = v.platform;
    if (platform === ctx.primaryPlatform || out.some((o) => o.platform === platform)) {
      return { ok: false, reason: `variants[].platform "${platform}" duplicates another copy; the top-level headline/body is already ${ctx.primaryPlatform ?? 'the primary'} copy, variants are for the other platforms` };
    }
    const headline = v.headline.trim();
    const body = v.body.trim();
    if (!headline || headline.length > ctx.rules.maxHeadlineChars || !body || body.length > ctx.rules.maxBodyChars) {
      return { ok: false, reason: `variant ${platform}: headline must be 1-${ctx.rules.maxHeadlineChars} and body 1-${ctx.rules.maxBodyChars} characters` };
    }
    const text = `${headline}\n${body}`;
    const banned = ctx.rules.bannedPhrases.filter((phrase) => phraseHit(text, phrase));
    if (banned.length > 0) return { ok: false, reason: `variant ${platform} uses banned phrases (${banned.slice(0, 5).map((p) => `"${p}"`).join(', ')}); rewrite without them` };
    if (urlsIn(text).some((u) => hostOf(u) !== ctx.userHost)) {
      return { ok: false, reason: `variant ${platform} links somewhere other than the operator-entered landing page; remove other URLs` };
    }
    if ((hasClaimLanguage(text) || hasOfferLanguage(text)) && !ctx.claimed) {
      return { ok: false, reason: `variant ${platform} makes factual claims or offers without citing accepted research findings in claims[]; cite them or remove them` };
    }
    const craft = checkCreativeCraft({ headline, body, platform });
    if (!craft.ok) return { ok: false, reason: `variant ${platform}: ${craft.reason}` };
    const cta = typeof v.ctaType === 'string' && ALLOWED_CTA_TYPES.has(v.ctaType) ? (v.ctaType as DraftVariant['ctaType']) : undefined;
    out.push({ platform, headline, body, ...(cta ? { ctaType: cta } : {}) });
  }
  const missing = [...new Set(ctx.cellPlatforms)].filter((p) => p !== ctx.primaryPlatform && !out.some((o) => o.platform === p));
  if (missing.length > 0) {
    return {
      ok: false,
      reason: `the plan runs on ${missing.join(', ')} too, but there is no copy written for it; add variants: [{platform, headline, body, ctaType}] with that platform's own native copy instead of reusing the ${ctx.primaryPlatform ?? 'primary'} copy`,
    };
  }
  return { ok: true, variants: out };
}

export function checkCreativeDraft(raw: Record<string, unknown>, input: DraftCheckInput): DraftCheck {
  const rules = input.rules ?? DEFAULT_CREATIVE_RULES;
  const userUrl = normalizeLandingPageUrl(input.userLandingPageUrl);
  if (!userUrl) {
    return {
      ok: false,
      code: 'user_input',
      reason:
        'creative.draft_post needs the operator-entered landing page URL (Hub userSuppliedInput.landingPageUrl). There is no default landing page; ask the operator for their page URL.',
    };
  }
  if (raw.landingPageUrl !== undefined && normalizeLandingPageUrl(raw.landingPageUrl) !== userUrl) {
    return {
      ok: false,
      code: 'user_input',
      reason: 'landingPageUrl in the draft does not match the operator-entered landing page; omit it or use the operator URL exactly',
    };
  }
  if (!input.research) {
    return {
      ok: false,
      code: 'research_not_accepted',
      reason:
        'Draft copy only from accepted research: run research.gather for the operator URL and wait for the operator to accept it, then draft again.',
    };
  }
  const headline = typeof raw.headline === 'string' ? raw.headline.trim() : '';
  const body = typeof raw.body === 'string' ? raw.body.trim() : '';
  if (!headline || headline.length > rules.maxHeadlineChars) {
    return { ok: false, code: 'creative_invalid', reason: `headline must be 1-${rules.maxHeadlineChars} characters` };
  }
  if (!body || body.length > rules.maxBodyChars) {
    return { ok: false, code: 'creative_invalid', reason: `body must be 1-${rules.maxBodyChars} characters` };
  }
  const text = `${headline}\n${body}`;
  const banned = rules.bannedPhrases.filter((phrase) => phraseHit(text, phrase));
  if (banned.length > 0) {
    return {
      ok: false,
      code: 'creative_invalid',
      reason: `the copy uses banned phrases (${banned.slice(0, 5).map((p) => `"${p}"`).join(', ')}); rewrite without them`,
    };
  }
  const userHost = hostOf(userUrl);
  const foreign = urlsIn(text).filter((u) => hostOf(u) !== userHost);
  if (foreign.length > 0) {
    return {
      ok: false,
      code: 'user_input',
      reason: 'the copy links somewhere other than the operator-entered landing page; remove other URLs (the ad already clicks through to the operator URL)',
    };
  }

  for (const brand of input.research.brandNames ?? []) {
    const trimmed = brand.trim();
    if (!trimmed) continue;
    if (phraseHit(text, trimmed) && !text.includes(trimmed)) {
      return {
        ok: false,
        code: 'creative_invalid',
        reason: `the landing page spells the brand as "${trimmed}"; use that exact spelling and casing`,
      };
    }
  }

  const isTrustedMediaHost = (url: string): boolean => {
    try {
      const host = new URL(url).hostname.toLowerCase();
      return (
        host === 'fal.media' ||
        host.endsWith('.fal.media') ||
        host === 'fal.run' ||
        host === 'images.pexels.com' ||
        host === 'videos.pexels.com' ||
        host === 'upload.wikimedia.org'
      );
    } catch {
      return false;
    }
  };
  const allowedImages = (input.research.imageUrls ?? [])
    .map((u) => normalizeLandingPageUrl(u))
    .filter((u): u is string => Boolean(u));
  let imageUrl: string | undefined;
  if (raw.imageUrl !== undefined) {
    const candidate = typeof raw.imageUrl === 'string' && raw.imageUrl.trim() ? normalizeLandingPageUrl(raw.imageUrl) : undefined;
    if (!candidate || (!allowedImages.includes(candidate) && !isTrustedMediaHost(candidate))) {
      return {
        ok: false,
        code: 'creative_invalid',
        reason:
          allowedImages.length > 0
            ? `imageUrl must be a validated landing-page image (${allowedImages.join(', ')}) or a generated/stock asset from creative.generate_media`
            : 'imageUrl must be a generated/stock asset from creative.generate_media or omitted for a text post',
      };
    }
    imageUrl = candidate;
  }
  // Invariant: a chosen image carries a recorded decision (reused asset, page image or generated, and why).
  let imageDecision: CheckedDraft['imageDecision'];
  if (imageUrl) {
    const d = raw.imageDecision;
    const choices = ['reused_asset', 'page_image', 'generated'] as const;
    if (!isRecord(d) || !choices.includes(d.choice as (typeof choices)[number]) || typeof d.reason !== 'string' || d.reason.trim().length < 10) {
      return {
        ok: false,
        code: 'creative_invalid',
        reason: 'imageUrl needs imageDecision {choice: reused_asset|page_image|generated, assetId?, reason}: say which image you chose and why it fits the hook',
      };
    }
    if (d.choice === 'page_image' && !allowedImages.includes(imageUrl)) {
      return { ok: false, code: 'creative_invalid', reason: 'imageDecision.choice is page_image but imageUrl is not one of the page\'s validated images' };
    }
    imageDecision = {
      choice: d.choice as (typeof choices)[number],
      ...(typeof d.assetId === 'string' && d.assetId.trim() ? { assetId: d.assetId.trim().slice(0, 128) } : {}),
      reason: d.reason.trim().slice(0, 600),
    };
  }

  const rawClaims = raw.claims === undefined ? [] : raw.claims;
  if (!Array.isArray(rawClaims) || rawClaims.length > CREATIVE_LOCKS.maxClaims) {
    return { ok: false, code: 'creative_invalid', reason: `claims must be an array of at most ${CREATIVE_LOCKS.maxClaims} {text, findingId}` };
  }
  const known = new Set(input.research.findingIds);
  const claims: DraftClaim[] = [];
  for (const c of rawClaims) {
    if (!isRecord(c) || typeof c.text !== 'string' || typeof c.findingId !== 'string' || !c.text.trim() || c.text.length > 300) {
      return { ok: false, code: 'creative_invalid', reason: 'each claim needs text (1-300 chars) and the findingId it comes from' };
    }
    if (!known.has(c.findingId)) {
      return {
        ok: false,
        code: 'creative_invalid',
        reason: `claim "${c.text.slice(0, 80)}" cites ${c.findingId}, which is not a finding in the accepted research; cite an accepted finding or drop the claim`,
      };
    }
    claims.push({ text: c.text.trim(), findingId: c.findingId });
  }
  if (/\b(?:operator:\s*replace|replace\s+this\s+(?:body|copy|headline)|placeholder\s+(?:body|copy|text))\b/i.test(text)) {
    return {
      ok: false,
      code: 'creative_invalid',
      reason: 'headline and body must be ready-to-publish consumer ad copy grounded in the accepted research/caption, never an operator placeholder instruction',
    };
  }
  if ((hasClaimLanguage(text) || hasOfferLanguage(text)) && claims.length === 0) {
    return {
      ok: false,
      code: 'creative_invalid',
      reason:
        'the copy makes factual claims or offers (numbers, prices, superlatives, "free <offer>", discounts) without citing accepted research findings; add claims[{text, findingId}] for an offer the landing page really makes, or remove it. Never invent an offer',
    };
  }
  const targeting = checkTargeting(raw.targeting, input.planRules);
  if (!targeting.ok) return { ok: false, code: 'creative_invalid', reason: targeting.reason };
  const plan = checkPlan(raw.plan, { ...(input.planRules ?? DEFAULT_PLAN_RULES), researchFindingIds: input.research.findingIds });
  if (!plan.ok) return { ok: false, code: 'creative_invalid', reason: plan.reason };
  if (
    plan.plan?.platform === 'reddit' &&
    /^\s*(?:(?:chose|chosen|selected|picked|using)\s+)?meta\b/i.test(plan.plan.reasons.platform ?? '')
  ) {
    return {
      ok: false,
      code: 'creative_invalid',
      reason:
        'plan.platform is "reddit" while plan.reasons.platform describes Meta; set plan.platform to "meta" and craft Meta-native creative (headline <= 40 chars, concise primary text, ctaType, and visualBrief or mediaUrl)',
    };
  }
  const craft = checkCreativeCraft({
    headline,
    body,
    platform: plan.plan?.platform,
  });
  if (!craft.ok) return { ok: false, code: 'creative_invalid', reason: craft.reason };
  const variants = checkVariants(raw.variants, {
    primaryPlatform: plan.plan?.platform,
    cellPlatforms: (plan.plan?.cells ?? []).filter((c) => c.stage !== 2).map((c) => c.platform),
    rules,
    userHost,
    claimed: claims.length > 0,
  });
  if (!variants.ok) return { ok: false, code: 'creative_invalid', reason: variants.reason };
  const rationale = typeof raw.rationale === 'string' && raw.rationale.trim() ? raw.rationale.trim().slice(0, 1000) : undefined;
  const imageSource: CheckedDraft['imageSource'] = imageUrl ? (isTrustedMediaHost(imageUrl) ? 'generated' : 'landing_page') : undefined;
  if (rationale && promisesNewImage(rationale) && imageSource !== 'generated') {
    return {
      ok: false,
      code: 'creative_invalid',
      reason: imageUrl
        ? `the rationale says a new image will be generated, but the draft sends ${imageUrl} (from the landing page); either call creative.generate_media and pass its URL as imageUrl, or describe the image actually used`
        : 'the rationale says a new image will be generated, but the draft has no generated image; call creative.generate_media and pass its URL as imageUrl, or drop that claim',
    };
  }
  let videoUrlRaw: string | undefined;
  if (raw.videoUrl !== undefined && typeof raw.videoUrl === 'string' && raw.videoUrl.trim()) {
    const candidateVideo = normalizeLandingPageUrl(raw.videoUrl.trim());
    const landingHost = new URL(userUrl).hostname.toLowerCase();
    const candidateHost = candidateVideo ? new URL(candidateVideo).hostname.toLowerCase() : '';
    if (!candidateVideo || (!isTrustedMediaHost(candidateVideo) && candidateHost !== landingHost)) {
      return {
        ok: false,
        code: 'creative_invalid',
        reason: 'videoUrl must be a generated/stock asset from creative.generate_media or hosted on the landing page domain',
      };
    }
    videoUrlRaw = candidateVideo;
  }
  const ALLOWED_CTA = new Set(['LEARN_MORE', 'WATCH_NOW', 'VIEW_MORE', 'SIGN_UP', 'SHOP_NOW', 'GET_QUOTE', 'DOWNLOAD', 'SUBSCRIBE', 'APPLY_NOW']);
  const ctaType = typeof raw.ctaType === 'string' && ALLOWED_CTA.has(raw.ctaType)
    ? (raw.ctaType as CheckedDraft['ctaType'])
    : undefined;
  const visualBrief = typeof raw.visualBrief === 'string' && raw.visualBrief.trim() ? raw.visualBrief.trim().slice(0, 2000) : undefined;
  return {
    ok: true,
    draft: {
      type: 'TEXT',
      headline,
      body,
      landingPageUrl: userUrl,
      ...(imageUrl ? { imageUrl } : {}),
      ...(imageSource ? { imageSource } : {}),
      ...(imageDecision ? { imageDecision } : {}),
      ...(videoUrlRaw ? { videoUrl: videoUrlRaw } : {}),
      ...(ctaType ? { ctaType } : {}),
      ...(visualBrief ? { visualBrief } : {}),
      claims,
      ...(variants.variants.length > 0 ? { variants: variants.variants } : {}),
      ...(rationale ? { rationale } : {}),
      researchArtifactId: input.research.artifactId,
      researchVersion: input.research.version,
      ...(targeting.targeting ? { targeting: targeting.targeting } : {}),
      ...(plan.plan ? { plan: plan.plan } : {}),
    },
  };
}
