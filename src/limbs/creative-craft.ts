/**
 * Code-side invariants for model-drafted ad copy (`creative.draft_post`). Code does NOT judge whether copy is good: that is the
 * brain's job (the planner, then the critique pass in loop/creative-critique.ts, both driven by the brief, retrieved case
 * studies and learnings). This module only enforces things that are true or false regardless of taste:
 *   - Meta headlines fit the placement (<= META_HEADLINE_MAX characters);
 *   - copy is never cut mid-sentence (ellipsis or a dangling word at the end);
 *   - an offer (free assessment, discount, ...) is a claim, so it needs a cited accepted finding; never invented.
 */

/** Meta renders about this many headline characters before truncating on most placements. */
export const META_HEADLINE_MAX = 40;

/** Offers a reader could act on. They are factual claims: only allowed when cited to an accepted finding (claims[]). */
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
  /** plan.platform; the headline limit applies when it is not "reddit". */
  platform: string | undefined;
}

export type CraftCheck = { ok: true } | { ok: false; reason: string };

export function checkCreativeCraft(input: CraftInput): CraftCheck {
  const headline = input.headline.trim();
  const body = input.body.trim();
  if (input.platform !== 'reddit' && headline.length > META_HEADLINE_MAX) {
    return {
      ok: false,
      reason: `the Meta headline "${headline}" is ${headline.length} characters, ${headline.length - META_HEADLINE_MAX} over the ${META_HEADLINE_MAX} limit, so Meta would cut it off. Resend it rewritten with fewer words (resending the same headline will fail again)`,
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
