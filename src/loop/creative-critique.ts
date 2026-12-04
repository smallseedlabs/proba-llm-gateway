/**
 * The brain's critique pass for ad copy. After the planner drafts (and the code invariants hold), a second model call reads the
 * draft the way a paid-social strategist would and either accepts it or sends back concrete, evidence-based feedback. What
 * "good" means comes from the retrieved case studies and the brief's creative guidance, not from rules in code: this module
 * contains no copy, phrase lists or thresholds. It fails open (an unavailable critic never blocks a draft), and it is bounded
 * so a run cannot loop on feedback.
 */
import { randomUUID } from 'node:crypto';
import type { LlmClient } from '../ports/llm-client.js';
import type { HubRunRequest } from '../types/run.js';

/** Revisions the critic may request per run. */
export const MAX_CRITIQUE_REVISIONS = 3;

const CRITIC_SYSTEM =
  "You are the critique pass of Proba, an AI marketing operator. You review ONE ad draft before the operator sees it. " +
  'Judge persuasion and craft only, using the creative guidance and case studies provided as your standard: would the intended audience stop, understand what is in it for them and take the next step? ' +
  'Review EACH field on its own, for EACH platform copy in the draft (the main copy and every variant): headline, primary text, call to action, and the visual brief. A strong primary text does not excuse a weak headline: the headline has to earn attention by itself, and a headline that merely restates the page title, tagline or category (compare it with the page facts) is a failure. ' +
  'Each platform copy should read as native to its platform, not a copy of another. ' +
  'Review the IMAGE too, using the [image] section (what it shows, how it was chosen) and the visual brief, against the hook and the [image cases]: the image must show the reader\'s pain, situation or outcome named in the hook. Revise when it only echoes the brand name (a seed for a company called Seed, a rocket for launch), is generic or decorative stock unrelated to the pain, shows a product screen or UI the page does not show, or contains numbers or claims. If there is no image description, judge the visual brief and say the image could not be seen. When the image is weak, say whether to reuse a listed asset or page image instead, or to regenerate with a prompt that depicts the hook. ' +
  'Check the brand name against the page facts: it must be spelled exactly as the site spells it, and if the site is inconsistent say so instead of guessing. ' +
  'Facts are not yours to add: never ask for numbers, outcomes, customers, offers or claims that are not already in the draft or the page facts, and never suggest inventing any. ' +
  'Also revise any copy that tells a story, experience or result as the company\'s own (for example "we spent months...", "our pilot failed...") unless the page facts say it happened: that is an invented claim even without numbers. ' +
  'If every field of every platform copy is good, accept. If not, say which field of which platform is weak and what kind of change would fix it, grounded in a named case where one applies, so the planner can redraft. ' +
  'Reply with JSON only: {"verdict":"accept"|"revise","feedback":"<2-5 sentences naming each weak field and platform, only when revising>"}.';

export interface CritiqueInput {
  llm: LlmClient;
  request: Pick<HubRunRequest, 'traceId' | 'parentSpanId' | 'workspaceId' | 'userId' | 'goalId' | 'threadId'>;
  /** The checked draft (headline, body, ctaType, rationale, plan.platform...). */
  draft: Record<string, unknown>;
  /** The brief's creative guidance and retrieved case studies for this run. */
  guidance: string | undefined;
  landingPageUrl: string | undefined;
  /** What the accepted research says about the page (page title, brand spelling, findings), so the critic can compare. */
  pageFacts?: string;
  /** The image chosen for the draft, as far as the run can describe it (no vision model is used). */
  image?: CritiqueImage;
  signal?: AbortSignal;
}

export interface CritiqueImage {
  url: string;
  /** reused_asset | page_image | generated (the brain's recorded decision). */
  choice?: string;
  reason?: string;
  /** library | page | generated | stock (where the run got it). */
  origin?: string;
  /** Library title/description/prompt, the page's alt text, or the generation prompt. */
  shows?: string;
}

export type Critique = { verdict: 'accept' } | { verdict: 'revise'; feedback: string };

function pick(draft: Record<string, unknown>) {
  const plan = draft.plan && typeof draft.plan === 'object' ? (draft.plan as Record<string, unknown>) : {};
  return {
    platform: plan.platform,
    headline: draft.headline,
    primaryText: draft.body,
    callToAction: draft.ctaType,
    visualBrief: draft.visualBrief,
    rationale: draft.rationale,
    variants: Array.isArray(draft.variants)
      ? (draft.variants as Array<Record<string, unknown>>).map((v) => ({ platform: v.platform, headline: v.headline, primaryText: v.body, callToAction: v.ctaType }))
      : undefined,
  };
}

export function parseCritique(text: string | null | undefined): Critique {
  const raw = (text ?? '').trim();
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return { verdict: 'accept' };
  try {
    const parsed = JSON.parse(json) as { verdict?: unknown; feedback?: unknown };
    const feedback = typeof parsed.feedback === 'string' ? parsed.feedback.trim() : '';
    if (parsed.verdict === 'revise' && feedback) return { verdict: 'revise', feedback: feedback.slice(0, 1200) };
  } catch {
    /* fail open */
  }
  return { verdict: 'accept' };
}

export async function critiqueCreativeDraft(input: CritiqueInput): Promise<Critique> {
  try {
    const idempotencyKey = randomUUID();
    const response = await input.llm.complete(
      {
        traceId: input.request.traceId,
        ...(input.request.parentSpanId ? { parentSpanId: input.request.parentSpanId } : {}),
        workspaceId: input.request.workspaceId,
        ...(input.request.userId ? { userId: input.request.userId } : {}),
        ...(input.request.goalId ? { goalId: input.request.goalId } : {}),
        ...(input.request.threadId ? { threadId: input.request.threadId } : {}),
        messages: [
          { role: 'system', content: CRITIC_SYSTEM },
          {
            role: 'user',
            content:
              `Landing page: ${input.landingPageUrl ?? 'unknown'}\n\n[page facts]\n${input.pageFacts?.trim() || 'none retrieved'}\n\n` +
              `${input.guidance?.trim() || '[no creative guidance retrieved]'}\n\n` +
              `[image]\n${input.image ? JSON.stringify(input.image, null, 2) : 'no image attached'}\n\n` +
              `[draft]\n${JSON.stringify(pick(input.draft), null, 2)}`,
          },
        ],
        maxTokens: 500,
        idempotencyKey,
      },
      { idempotencyKey, ...(input.signal ? { signal: input.signal } : {}) }
    );
    return parseCritique(response.message.content);
  } catch {
    return { verdict: 'accept' };
  }
}
