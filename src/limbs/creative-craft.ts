/**
 * Craft gate for model-drafted ad copy (`creative.draft_post`). The safety checks in creative-draft.ts keep copy honest;
 * this gate keeps it from being generic. "Claim-free" means no invented numbers, outcomes or offers. It does NOT mean no hook:
 * a draft that only describes the company ("X is a studio that builds Y ... take a look") is refused with a reason the
 * model can act on, and it redrafts inside the same run (refused drafts are returned to the model as a tool result).
 *
 * Every rule here is a deterministic invariant (no model call, no scoring): it either holds or the draft is refused.
 */

/** Meta renders ~40 characters of headline before truncating on most placements. */
export const META_HEADLINE_MAX = 40;
/** Meta shows roughly this many characters of primary text before "... See more": the hook has to land inside it. */
export const HOOK_WINDOW_CHARS = 125;

/** Opening that describes the company instead of speaking to the reader's problem. */
const COMPANY_DESCRIPTION_OPENER =
  /^(?:(?:we(?:'re|\s+are)|our\s+(?:company|studio|lab|team|mission)\b)|[^.!?\n]{0,60}?\b(?:is|are)\s+(?:a|an|the)\s+[^.!?\n]{0,70}?\b(?:studio|company|agency|lab|laboratory|firm|consultancy|start-?up|business|provider)\b)/i;

/** Filler that fills space without saying anything about the reader's problem or the benefit. */
const FILLER_PHRASES: readonly RegExp[] = [
  /\bno\s+(?:hype|big\s+claims|black\s+boxes|growth[- ]hype|jargon|fluff)\b/i,
  /\b(?:take|have)\s+a\s+look\s+(?:at|around)\b/i,
  /\bcheck\s+(?:us|it|this|that|them|out\s+(?:our|what|how))\b/i,
  /\blearn\s+more\s+about\s+(?:us|our)\b/i,
  /\bsee\s+what\s+we(?:'re|\s+are)\s+(?:up\s+to|building|working\s+on)\b/i,
];

/** Offers a reader could act on. Only allowed when cited to an accepted finding (claims[]), never invented. */
export const OFFER_PATTERNS: readonly RegExp[] = [
  /\bfree\s+(?:assessment|audit|consultation|consult|trial|demo|quote|workshop|call|session|preview|access|ebook|guide|report|pilot|review|checklist|template)s?\b/i,
  /\b(?:discount|limited[- ]time|early[- ]bird)\b/i,
  /\b\d+\s*%\s*off\b/i,
];

const DANGLING_LAST_WORD =
  /\b(?:and|or|but|the|a|an|of|to|for|with|in|on|at|by|from|that|which|your|our|their|as|is|are|than|then|into|about|so|if)$/i;

export function hasOfferLanguage(text: string): boolean {
  return OFFER_PATTERNS.some((re) => re.test(text));
}

export function endsMidSentence(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/(?:…|\.{3})$/.test(t)) return true;
  return DANGLING_LAST_WORD.test(t.replace(/[\s"'”’)\]]+$/, ''));
}

export interface CraftInput {
  headline: string;
  body: string;
  /** plan.platform; Meta-only rules (headline length) apply when it is not "reddit". */
  platform: string | undefined;
  brandNames?: readonly string[];
}

export type CraftCheck = { ok: true } | { ok: false; reason: string };

function firstSentence(text: string): string {
  const flat = text.trim().replace(/\s+/g, ' ');
  const m = flat.match(/^.*?[.!?](?:\s|$)/);
  return (m ? m[0] : flat).trim();
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function checkCreativeCraft(input: CraftInput): CraftCheck {
  const headline = input.headline.trim();
  const body = input.body.trim();
  const fix =
    'Lead with a specific problem the reader has right now (or a question about it), put the benefit in the headline, and use only facts and offers from the accepted research. "Claim-free" means no invented numbers, outcomes or offers, not no hook.';

  if (input.platform !== 'reddit' && headline.length > META_HEADLINE_MAX) {
    return {
      ok: false,
      reason: `the Meta headline is ${headline.length} characters; keep it to ${META_HEADLINE_MAX} or fewer so it is not cut off, and make it benefit-led (what the reader gets), not a label. ${fix}`,
    };
  }
  for (const brand of input.brandNames ?? []) {
    const b = brand.trim();
    if (!b) continue;
    if (new RegExp(`(?:[-–—|:·]\\s*${escapeRe(b)}\\s*$)|(?:^\\s*${escapeRe(b)}\\s*[-–—|:·])`, 'i').test(headline)) {
      return {
        ok: false,
        reason: `the headline spends its limited space on the brand name "${b}" (the ad already shows the page name); use the headline for the benefit. ${fix}`,
      };
    }
  }
  const opener = firstSentence(body).slice(0, HOOK_WINDOW_CHARS * 2);
  if (COMPANY_DESCRIPTION_OPENER.test(opener)) {
    return {
      ok: false,
      reason: `the primary text opens by describing the company ("${opener.slice(0, 80)}"); the first ${HOOK_WINDOW_CHARS} characters are all most people read, so open with the reader's problem or a question about it. ${fix}`,
    };
  }
  const filler = FILLER_PHRASES.find((re) => re.test(`${headline}\n${body}`));
  if (filler) {
    const hit = `${headline}\n${body}`.match(filler)?.[0] ?? '';
    return {
      ok: false,
      reason: `the copy uses generic filler ("${hit}") instead of a concrete problem, benefit or next step. ${fix}`,
    };
  }
  if (endsMidSentence(body) || endsMidSentence(headline)) {
    return {
      ok: false,
      reason: 'the copy ends mid-sentence (an ellipsis or a dangling word); finish the sentence and end on a complete line.',
    };
  }
  return { ok: true };
}
