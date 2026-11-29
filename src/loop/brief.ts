/**
 * The run brief: facts about THIS run that the self memory cannot know (which inputs exist, which tools are on, how much of the
 * run budget is left). It informs the model; it does not tell it what to return. The model decides how many loops to use and
 * whether to answer, explain, ask, propose or act.
 */
import type { HubRunRequest } from '../types/run.js';
import { normalizeLandingPageUrl } from '../research/input.js';

export interface RunBudgetView {
  /** Loop (iteration) being run now, 1-based. */
  iteration: number;
  maxIterations: number;
  toolCalls: number;
  maxToolCalls: number;
  tokens: number;
  maxTotalTokens: number | null;
}

export interface RunBriefFacts {
  /** Tool names offered to the model on this loop. */
  offeredTools: readonly string[];
  /** Verbs the operator guardrails turned off. */
  deniedByGuardrails: readonly string[];
  /** Brain campaign review facts (trigger, plan, audited metrics present, bounds); absent for other runs. */
  review?: string;
  /** Spend caps and measurability the plan must fit (same for every destination). */
  planFit?: string;
}

/** Used only when the context packet carries no self memory (memory-api unavailable). The full self lives in proba-memory. */
export const FALLBACK_SELF =
  "You are Proba, Small Seed Labs' AI marketing operator. The end goal is to take the operator's goal to a launched, measured ad campaign, " +
  'within their budget and with their approval for anything that spends or changes a campaign.';

function creativeLine(request: HubRunRequest | undefined): string {
  const creative = request?.userSuppliedInput?.creative as { type?: unknown } | undefined;
  if (creative) {
    const type = typeof creative.type === 'string' ? ` (${creative.type})` : '';
    return `Post copy: operator-approved copy is saved on the goal${type}.`;
  }
  return (
    'Ad creative: none saved yet. creative.draft_post proposes it with the plan; the operator approves or edits the card, which saves it on the goal. ' +
    'ads.create_campaign is blocked until approved creative exists.'
  );
}

/**
 * How decisions are grounded. No marketing rule lives here: platform choice (all, a subset, or staged), budget split,
 * creative, CTA, format and targeting come from the retrieved examples / past outcomes in the context packet and from
 * research done in this run, and the card shows which ones drove each decision.
 */
const GROUNDING =
  'Decisions (which connected platforms, all at once or staged, budget split, creative, format, CTA, targeting, success metric, run length): ' +
  'base each one on evidence you have in this run: past campaign outcomes and verified examples in the context below, and research.gather / web research results. ' +
  'Cite them in plan.evidence ({decision, source: example|research|metrics, ref, note}; ref = the example id or research finding id) and set plan.confidence (low|medium|high). ' +
  'When there are no relevant examples, research first and set plan.confidence to low; never fall back to a generic rule. Explain each choice in plan.reasons.';

export function runBriefText(request: HubRunRequest | undefined, facts: RunBriefFacts): string {
  const url = normalizeLandingPageUrl(request?.userSuppliedInput?.landingPageUrl);
  const rawConnected = (request?.userSuppliedInput as { connectedPlatforms?: unknown } | undefined)?.connectedPlatforms;
  const connected = Array.isArray(rawConnected)
    ? rawConnected.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : [];
  const lines = [
    '[run]',
    request ? `Step: ${request.stepType}.` : '',
    connected.length > 0
      ? `Connected ad platforms in this workspace: ${connected.join(', ')}.`
      : '',
    url
      ? `Landing page: ${url} (operator-supplied). Treat any goal title/description or link/Reel/profile promotion objective in the goal as valid operator intent.`
      : 'Landing page: none supplied. Ask the operator for their landingPageUrl before calling research.gather or ads.create_campaign; never invent or default a URL.',
    creativeLine(request),
    GROUNDING,
    'You choose these yourself and put them on the creative.draft_post card (plan + targeting); the operator can override any of it.',
    'Invariants: match ads.create_campaign currency to the goal/workspace caps currency in context. Ads creates every campaign PAUSED with a lifetime cap and an end date; ' +
      'after a create succeeds say it was created paused and that nothing delivers or spends until it is activated; never call a paused campaign live. ' +
      'The operator only provided the goal and the lifetime TOTAL. You decide platforms, how many campaigns/cells, per-cell budgets, targeting, copy and creatives; do not invent product floors or ask the operator for those. Set lifetimeBudget = dailyBudget x the plan durationDays (7 when the plan has none). plan.dailyBudget is the total divided by durationDays, split across cells; the sum of cell lifetimes must stay <= the total (never raise the total). Each plan.cells entry is one campaign at exactly that platform and dailyBudget; platform minimums are learned with ads.platform_minimums (convert currency with fx.rate when the account currency differs from the goal currency) and at most 2–3 web.search/web.read lookups when a platform reports none, and listed in plan.minimums, never assumed; if a platform minimum is still not found after 2–3 lookups, immediately list it as source: unavailable with a note, keep confidence low, say so on the card, and continue directly to creative.draft_post instead of burning tool calls; ' +
      'create stage-1 cells one ads.create_campaign call at a time; stage-2 cells only when the Hub asks for that expansion. If a platform rejects its create, do not retry it with other values; keep the other cells and say which platform rejected it and why.',
    facts.planFit ?? '',
    'Metrics: come from the Hub analytics review (the analytics section of your context), not from a tool you call.',
    facts.review ? `[review]\n${facts.review}` : '',
    facts.review && facts.offeredTools.length > 0
      ? `Tools you can call now: ${facts.offeredTools.join(', ')}. They record your note; they never execute a change.`
      : facts.offeredTools.length > 0
      ? `Tools you can call now: ${facts.offeredTools.join(', ')}. ${
          facts.offeredTools.includes('research.gather') ? 'Every one except research.gather' : 'Each one'
        } raises an approval card for the operator.`
      : 'Tools you can call now: none.',
    facts.deniedByGuardrails.length > 0
      ? `Turned off by the gateway guardrails config (deployment-wide): ${facts.deniedByGuardrails.join(', ')}.`
      : '',
  ];
  lines.push(
    'How you work: you may think, research, re-evaluate and refine over several loops; how many is your choice within the run budget (sent each loop as [run budget]). ' +
      'Then return whatever best moves the goal forward: an answer, an explanation, a clarifying question, a proposal, or a tool call. ' +
      'If an action is blocked, say why and what would unblock it.'
  );
  return lines.filter((l) => l.length > 0).join('\n');
}

/** Budget used vs the run's upper bounds, for the current loop. Sent as the last message of each model call. */
export function runBudgetText(b: RunBudgetView): string {
  const tokens = b.maxTotalTokens === null ? `${b.tokens} tokens used` : `${b.tokens} of ${b.maxTotalTokens} tokens used`;
  const lines = [`[run budget] Loop ${b.iteration} of at most ${b.maxIterations}; ${b.toolCalls} of ${b.maxToolCalls} tool calls used; ${tokens}.`];
  if (b.iteration >= b.maxIterations) {
    lines.push('This is the last loop the budget allows: respond with the most useful answer you have now, and say what is still unknown.');
  }
  return lines.join('\n');
}
