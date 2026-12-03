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
export const MAX_CRITIQUE_REVISIONS = 2;

const CRITIC_SYSTEM =
  "You are the critique pass of Proba, an AI marketing operator. You review ONE ad draft before the operator sees it. " +
  'Judge persuasion and craft only, using the creative guidance and case studies provided as your standard: would the intended audience stop, understand what is in it for them and take the next step? ' +
  'Compare against what the strongest cases do (hook, specificity, benefit, call to action) and against the page the ad leads to. ' +
  'Facts are not yours to add: never ask for numbers, outcomes, customers, offers or claims that are not already in the draft or the research, and never suggest inventing any. ' +
  'If the draft is already good, accept it. If not, say what is weak and what kind of change would fix it, grounded in a named case where one applies, so the planner can redraft. ' +
  'Reply with JSON only: {"verdict":"accept"|"revise","feedback":"<2-4 sentences, only when revising>"}.';

export interface CritiqueInput {
  llm: LlmClient;
  request: Pick<HubRunRequest, 'traceId' | 'parentSpanId' | 'workspaceId' | 'userId' | 'goalId' | 'threadId'>;
  /** The checked draft (headline, body, ctaType, rationale, plan.platform...). */
  draft: Record<string, unknown>;
  /** The brief's creative guidance and retrieved case studies for this run. */
  guidance: string | undefined;
  landingPageUrl: string | undefined;
  signal?: AbortSignal;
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
              `Landing page: ${input.landingPageUrl ?? 'unknown'}\n\n` +
              `${input.guidance?.trim() || '[no creative guidance retrieved]'}\n\n` +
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
