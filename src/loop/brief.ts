/**
 * The run brief: facts about THIS run that the self memory cannot know (which inputs exist, which tools are on, how much of the
 * run budget is left). It informs the model; it does not tell it what to return. The model decides how many loops to use and
 * whether to answer, explain, ask, propose or act.
 */
import type { HubRunRequest } from '../types/run.js';
import { normalizeLandingPageUrl } from '../research/input.js';
import { isAutonomousStepType } from '../preflight/intent.js';
import type { LearningExamples } from '../learning/scheduler.js';
import { formatLearningBrief, type LearningRunConstraints } from './learning-flow.js';

export interface RunBudgetView {
  /** Loop (iteration) being run now, 1-based. */
  iteration: number;
  maxIterations: number;
  toolCalls: number;
  maxToolCalls: number;
  tokens: number;
  maxTotalTokens: number | null;
}

export interface CaseRetrievalBriefFacts {
  /** Whether memory case retrieval was attempted on this loop. */
  ran: boolean;
  /** How many cases were injected into the brief. */
  caseCount: number;
  /** Non-secret failure reason when retrieval failed; planning continues. */
  error?: string;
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
  /** Creative case studies retrieved for this run. */
  creativeCases?: string;
  /** Whether case retrieval ran and how many cases were used (debug/observability). */
  caseRetrieval?: CaseRetrievalBriefFacts;
  /** Learning run examples, constraints and pending needs; present only for autonomous_learning runs. */
  learning?: {
    examples: LearningExamples | undefined;
    constraints: LearningRunConstraints;
    needs: import('../learning/needs.js').LearningNeed[];
  };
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
  'base each one on evidence you have in this run: past campaign outcomes and verified examples in the context below, creative case studies when available, and research.gather / web research results. ' +
  'Cite them in plan.evidence ({decision, source: example|research|metrics, ref, note}; ref = the example id or research finding id) and set plan.confidence (low|medium|high). ' +
  'When there are no relevant examples or cases, research first and set plan.confidence to low; never fall back to a generic rule. Explain each choice in plan.reasons.';

const CREATIVE_PROCESS =
  'Creative process: When landing page evidence is thin (only brand-level findings, no product details), use web.read to read linked pages on the destination site ' +
  'and comparable ads/pages in the niche (bounded: web.read is limited per run). Save distilled learnings with creative.save_learning. ' +
  'Then draft 3 candidate creatives. Compare each against the retrieved case studies (or search more with creative.search_cases). ' +
  'Pick the strongest and state why in plan.evidence. If the business offer is still unknown: operator mode asks one short question via the existing ask mechanism; ' +
  'managed mode picks the best honest option.';

/**
 * What good copy looks like is taught by the retrieved case studies and creative guidance above, and judged by the critique pass
 * (loop/creative-critique.ts). This text carries no copy rules; it only fixes what "claim-free" means and points at the standard.
 */
export const CREATIVE_CRAFT =
  'Creative standard: "claim-free" limits FACTS only (no invented numbers, outcomes, customers or offers); it does not mean bland. ' +
  'Draft the way the strongest case studies above do, using the specifics in the accepted research and pages you read, and cite the case that shaped your choice in plan.evidence. ' +
  'Your draft is reviewed by a critique pass against those same cases before the operator sees it; if it sends feedback, redraft with it. Meta headlines must fit 40 characters. Say in rationale which audience pain or aspiration you chose and why. ' +
  'Write each platform in the plan its own copy: the top-level headline/body is plan.platform\'s and variants carries the others; each gets its own hook, headline and primary text shaped for how people read that platform, and a headline that only restates the page title or tagline is not a headline. Use the brand name exactly as the site spells it. ' +
  'Meta Feed needs an image, chosen reuse-first without lowering quality. First call creative.list_assets: it returns past library assets and the landing page\'s own images, each with what it shows. Judge each yourself against your hook and the [image cases]: reuse one only if it visibly shows the reader\'s pain, situation or outcome and would stop the scroll; an image that merely matches the brand name (a seedling for "Seed", a rocket for "Launch"), generic stock, a logo card or a wide banner that is mostly text is not good enough. Prefer 4:5 for Meta Feed; 1.91:1 works but loses feed space. ' +
  'If nothing passes, call creative.generate_media (kind image, source ai, aspectRatio 4:5) with justification and evidence naming what you reviewed and why it fell short, and a prompt that depicts the hook\'s pain or outcome as a concrete scene: no brand puns, no product screens or UI, no logos, no text, no numbers. ' +
  'Pass the chosen URL as imageUrl together with imageDecision {choice: reused_asset|page_image|generated, assetId if reused, reason tying the image to the hook}. If the critique rejects the image, reuse a better listed image or regenerate with its feedback (at most two regenerations). If generation is unavailable, draft without an image and say so in the rationale.';

function autonomousBriefSection(request: HubRunRequest | undefined): string {
  if (!request || !isAutonomousStepType(request.stepType)) return '';
  const payload = request.command.payload;
  const p =
    typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const trigger = typeof p.trigger === 'string' && p.trigger.trim() ? p.trigger.trim() : 'unknown';
  const goalStateCard = p.goalStateCard !== undefined ? JSON.stringify(p.goalStateCard) : 'none';
  const remainingEnvelope = p.remainingEnvelope !== undefined ? JSON.stringify(p.remainingEnvelope) : 'none';
  return [
    '[autonomous]',
    `Trigger: ${trigger}.`,
    `Goal State Card: ${goalStateCard}.`,
    `Remaining Envelope: ${remainingEnvelope}.`,
    'Act strictly within the approved remainingEnvelope without requiring full chat history replay. Choose one bounded action: ads.create_campaign (compressed retry), ads.update_campaign (cross-platform reallocation), ads.pause_campaign, creative.generate_media / creative.draft_post, or a concise noop/hold explanation.',
  ].join('\n');
}

export function runBriefText(request: HubRunRequest | undefined, facts: RunBriefFacts): string {
  // Learning runs use a separate brief format
  if (request?.stepType === 'autonomous_learning' && facts.learning) {
    return formatLearningBrief(facts.learning.examples, facts.learning.constraints, facts.learning.needs ?? []);
  }
  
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
      ? `Landing page: ${url} (operator-supplied). Goal title/description is valid operator intent. ` +
        'NEVER stop to ask the operator to confirm this URL is the intended destination, NEVER ask what the Reel/page is about before drafting, and NEVER ask permission to draft the creative card. ' +
        'If research metadata is sparse (e.g. an Instagram Reel or social link), immediately call creative.draft_post with copy at the standard of the case studies (claim-free limits facts, not craft), WATCH_NOW/LEARN_MORE CTA, and any extracted cover/media (or copy-led format) so the operator receives the interactive plan card directly and can edit anything there.'
      : 'Landing page: none supplied. Ask the operator for their landingPageUrl before calling research.gather or ads.create_campaign; never invent or default a URL.',
    creativeLine(request),
    GROUNDING,
    facts.creativeCases ?? '',
    facts.caseRetrieval
      ? `[case retrieval] ran=${facts.caseRetrieval.ran}; cases=${facts.caseRetrieval.caseCount}${
          facts.caseRetrieval.error ? `; error=${facts.caseRetrieval.error}` : ''
        }.`
      : '',
    CREATIVE_PROCESS,
    CREATIVE_CRAFT,
    'You choose these yourself and put them on the creative.draft_post card (plan + targeting); the operator can override any of it. ' +
      'Set pointed, product-specific audience targeting grounded in the retrieved targeting case studies and landing page audience so spend is never wasted on generic traffic: ' +
      'on Meta include 3-5 specific interests plus ageMin/ageMax, geolocations, languages (and gender only when product-specific) — never leave Meta as bare country + language unless requested; ' +
      'on Reddit include relevant communities (subreddits) and keywords, plus waste-cutting exclusions (excludedCommunities, excludedKeywords) when consumer/off-topic terms would waste niche/B2B spend, placements (locations: FEED/COMMENTS_PAGE), device filter (platforms) when product-fit, and expandTargeting: false (and never pass Meta free-text interests to Reddit). ' +
      'Use schedule.windows dayparting on ads.create_campaign when the product is clearly B2B/business-hours only.',
    'Invariants: match ads.create_campaign currency to the goal/workspace caps currency in context. Ads creates every campaign PAUSED with a lifetime cap and an end date, and Hub automatically activates verified deliverable campaigns (`deliverableAd: true`) unless activation is blocked or paused by policy. ' +
      'Report the actual returned status (`providerStatus` / activation state) accurately—never claim a paused campaign is live. ' +
      'The operator only provided the goal and the lifetime TOTAL. You decide platforms, durationDays, how many campaigns/cells, per-cell budgets, targeting, copy and creatives; do not invent numbers or ask the operator for those. ' +
      'Schema/caps: lifetimeBudget = dailyBudget x durationDays; sum(cell lifetimes) <= total. When only a lifetime total is set, there is no separate daily cap—compress durationDays (e.g. 2 days @ £5/day = £10) so dailyBudget clears the platform minimum. ' +
      'Record platform minimums learned from ads.platform_minimums (using `cachedMinimum` if returned, and fx.rate when account currency differs) in plan.minimums. When a connected platform\'s minimum is unknown (ads.platform_minimums returned not_exposed_by_platform_api or provider_error without cachedMinimum), immediately use source: provisional_try_on_launch to keep that platform in the plan—do NOT spend web.search/web.read turns searching help docs for minimums; the minimum is verified at launch, ad-domain retry handles refusals, and run-loop auto-rebalance reallocates to platforms that succeed. Reserve source: unavailable for platforms that truly cannot run (not connected, no ad account). ' +
      'Create stage-1 cells one ads.create_campaign call at a time; stage-2 cells only when Hub requests expansion. If a platform rejects a create, do not retry with invented values; report which platform rejected it and why.',
    facts.planFit ?? '',
    autonomousBriefSection(request),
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
  } else if (b.toolCalls >= 8) {
    lines.push('Avoid repeating unsuccessful web lookups; proceed with verified data and mark unfound items unavailable.');
  }
  return lines.join('\n');
}
