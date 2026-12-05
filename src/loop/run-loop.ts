import { compactMessagesForLlm, contextItemRefs } from './messages.js';
import { DEFAULT_PLAN_RULES, type MinimumsContext } from '../limbs/plan-sections.js';
import { hasSpendCaps, mergeSpendCaps, spendCapsBriefText } from '../limbs/plan-fit.js';
import { sanitizeTargetingForPlatform } from '../limbs/policy.js';
import { calculateRebalanceUpdates, type ApprovedLaunchContext, type CreatedCampaign, type RebalanceContext } from '../limbs/rebalance.js';
import { randomUUID } from 'node:crypto';
import {
  exampleAllowlistForRun,
  fetchRelevantCases,
  formatCasesForBrief,
  formatImageCasesForBrief,
  imageCaseContext,
  rememberRetrievedCases,
  type CreativeCaseContext,
} from './creative-cases.js';
import {
  AmbiguousOutcomeError,
  ApprovalRequiredError,
  BudgetExhaustedError,
  PolicyDeniedError,
  PreflightBlockedError,
  ToolRefusedError,
} from '../errors.js';
import type { AdsDomainPort } from '../ports/ads.js';
import type { ResearchArtifactStore } from '../ports/research.js';
import type { AnalyticsDecisionStore } from '../analytics/store.js';
import type { ActionOutcomeStore, ActionPolicyStore } from '../action-policy/store.js';
import { campaignIdOf, evaluateActionPolicy } from '../action-policy/evaluate.js';
import { runAnalyticsReview } from './analytics-review.js';
import { brainReviewBrief, finishBrainReview, handleReviewCall, isBrainReview, isReviewVerb, prepareBrainReview } from './brain-review.js';
import { approvedActionFromRequest, runApprovedAction } from './approved-action.js';
import { verbByName } from '../limbs/catalog.js';
import { applyResearchResume, isResearchAcceptPending } from '../research/acceptance.js';
import { lookupCurrentArtifact } from '../research/gather.js';
import { readUserSuppliedLanding } from '../research/input.js';
import { isPageImageSourceId, parseBrandNameFromFinding } from '../research/page-assets.js';
import type { ResearchArtifact } from '../types/research.js';
import {
  applyPreflightToRecord,
  graphAuditDetails,
  invalidateAdsRemoteEvidence,
  offeredToolFilter,
  runPreflight,
} from '../preflight/engine.js';
import type { CapabilityNeed } from '../types/preflight.js';
import { canonicalArgsHash } from '../audit/canonical.js';

const MAX_CHAT_TOOL_RESULT_CHARS = 1800;

const UNTRIMMED_CHAT_KEYS = new Set(['url', 'imageUrl', 'assetUrl', 'landingUrl']);

function trimLongStringsForChat(
  value: unknown,
  depth = 0,
  key?: string,
  maxStr = 260,
  maxItems = 12
): unknown {
  if (typeof value === 'string') {
    if (key && UNTRIMMED_CHAT_KEYS.has(key)) return value;
    return value.length > maxStr ? `${value.slice(0, maxStr)}...` : value;
  }
  if (depth >= 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, maxItems).map((item) => trimLongStringsForChat(item, depth + 1, undefined, maxStr, maxItems));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = trimLongStringsForChat(v, depth + 1, k, maxStr, maxItems);
  }
  return out;
}

/**
 * Compact oversized tool outputs BEFORE appending to `record.messages` so prompt size stays small
 * without mutating earlier messages (preserving DeepSeek prefix caching) and always emitting valid JSON.
 */
function compactToolResultForChat(result: unknown): string {
  const raw = JSON.stringify(result);
  if (raw.length <= MAX_CHAT_TOOL_RESULT_CHARS) return raw;
  const compacted = JSON.stringify(trimLongStringsForChat(result));
  if (compacted.length <= MAX_CHAT_TOOL_RESULT_CHARS) return compacted;
  const tighter = JSON.stringify(trimLongStringsForChat(result, 0, undefined, 100, 6));
  if (tighter.length <= MAX_CHAT_TOOL_RESULT_CHARS) return tighter;
  const tightest = JSON.stringify(trimLongStringsForChat(result, 0, undefined, 60, 3));
  if (tightest.length <= MAX_CHAT_TOOL_RESULT_CHARS) return tightest;
  const rec = result && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>) : {};
  return JSON.stringify({
    ok: rec.ok ?? true,
    ...(typeof rec.code === 'string' ? { code: rec.code } : {}),
    ...(typeof rec.message === 'string' ? { message: rec.message.slice(0, 300) } : {}),
    truncated: true,
    note: 'Oversized tool result compacted for chat context.',
  });
}
import { hashedLlmTurn } from '../audit/fingerprint.js';
import type { BrainOutput, ContextPacket, StepType } from '../protocol.js';
import { hasCompactAutonomousState, isAutonomousStepType } from '../preflight/intent.js';
import {
  AutonomousCircuitBreaker,
  defaultAutonomousCircuitBreaker,
  extractAutonomousCircuitInputs,
} from './autonomous-circuit-breaker.js';
import type { ApprovalGate } from '../ports/approval.js';
import type { ContextPort } from '../ports/context.js';
import { ContextClientError } from '../ports/context.js';
import type { LimbExecutor } from '../ports/limbs.js';
import { type CritiqueImage, critiqueCreativeDraft, MAX_CRITIQUE_REVISIONS } from './creative-critique.js';
import { LlmClientError, type LlmClient } from '../ports/llm-client.js';
import type { PolicyEngine } from '../ports/policy.js';
import type { LlmTurnRecord, PendingApproval, RunRecord, ToolTurnRecord } from '../ports/run-store.js';
import type { Clock } from '../ports/clock.js';
import type { GatewayServiceConfig } from '../types/config.js';
import type { CompleteRequest, LlmMessage, LlmToolCall, TurnResponse } from '../types/llm.js';
import type { HubRunRequest, RunSnapshot, RunStatus } from '../types/run.js';
import type { RunUsageLedger } from '../usage/reservations.js';
import type { Cancellation } from '../ports/cancellation.js';
import { initialMessages, offeredTools, parseToolArguments, refreshSystem, runBudgetMessage } from './messages.js';
import type { RunBriefFacts } from './brief.js';
import { creativeRulesFrom, NO_GUARDRAILS, verbMode } from '../guardrails/guardrails.js';
import { gatewayAuditEvent, llmTurnAuditEvents } from './audit-events.js';
import { blockedReplyOutputs, blockedReplyText } from './blocked-reply.js';
import { RequestValidationError } from '../errors.js';
import { recordHubPaidAction } from '../media/asset-store.js';

export interface LoopBodyDeps {
  config: GatewayServiceConfig;
  clock: Clock;
  llm: LlmClient;
  context: ContextPort;
  policy: PolicyEngine;
  approval: ApprovalGate;
  tools: LimbExecutor;
  ads: AdsDomainPort;
  researchStore: ResearchArtifactStore;
  analyticsStore: AnalyticsDecisionStore;
  actionPolicyStore: ActionPolicyStore;
  actionOutcomeStore: ActionOutcomeStore;
  knowledge?: import('../adapters/memory-knowledge.js').MemoryKnowledgeReader & import('../adapters/memory-knowledge.js').MemoryKnowledgeWriter;
  learningNeeds?: import('../learning/needs-port.js').LearningNeedsPort;
  persist: (record: RunRecord) => Promise<void>;
  relay: (record: RunRecord) => Promise<void>;
  autonomousCircuitBreaker?: AutonomousCircuitBreaker;
  /** Run the brain's critique pass on creative.draft_post drafts (off in unit tests so scripted LLMs stay deterministic). */
  creativeCritique?: boolean;
}

const CONTRACT_PLATFORMS = new Set(['meta', 'reddit']);

const AUTONOMOUS_ALLOWED_VERBS = new Set([
  'ads.create_campaign',
  'ads.update_campaign',
  'ads.pause_campaign',
  'ads.platform_minimums',
  'creative.generate_media',
  'creative.draft_post',
]);

/** Runs Ads campaign-validate for a create, or for a plan card's proposed targeting. */
export async function adsContractRefusal(
  deps: Pick<LoopBodyDeps, 'ads'>,
  request: Pick<HubRunRequest, 'workspaceId' | 'userId' | 'goalId'> & { traceId?: string },
  verb: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ code: string; message: string } | null> {
  const base = { workspaceId: request.workspaceId, userId: request.userId, ...(request.goalId ? { goalId: request.goalId } : {}), ...(request.traceId ? { traceId: request.traceId } : {}), signal };
  if (verb === 'ads.create_campaign') {
    const r = await deps.ads.validateCampaign({ ...base, args });
    return r.ok ? null : { code: r.code, message: r.message };
  }
  if (verb === 'creative.draft_post') {
    const targeting = args.targeting;
    if (!targeting || typeof targeting !== 'object' || Array.isArray(targeting)) return null;
    const plan = (args.plan && typeof args.plan === 'object' ? args.plan : {}) as Record<string, unknown>;
    const platform = typeof plan.platform === 'string' ? plan.platform : undefined;
    if (!platform || !CONTRACT_PLATFORMS.has(platform)) {
      return { code: 'invalid_request', message: 'plan.platform (meta or reddit) is required when the plan proposes targeting, so the targeting can be checked against that platform' };
    }
    const scopedTargeting =
      sanitizeTargetingForPlatform(platform, targeting as Record<string, unknown>, false) ?? {};
    if (Object.keys(scopedTargeting).length === 0) return null;
    const r = await deps.ads.validateCampaign({ ...base, platform, targeting: scopedTargeting });
    return r.ok ? null : { code: r.code, message: r.message };
  }
  return null;
}

export async function runBoundedLoop(
  deps: LoopBodyDeps,
  record: RunRecord,
  request: HubRunRequest,
  cancellation: Cancellation,
  usage: RunUsageLedger
): Promise<RunSnapshot> {
    if (record.pendingApproval && request.resume) {
    try {
      if (isResearchAcceptPending(record.pendingApproval)) {
        const leftover = await settleResearchAcceptance(deps, record, request);
        if (leftover === 'wait') {
          return record.snapshot ?? snapshotOf(record, 'awaiting_approval');
        }
        if (leftover.length > 0) {
          // Rebuild the example allowlist from the run record (retrieval + tool turns + stored context refs).
          await dispatchTools(deps, record, request, leftover, cancellation, usage);
        }
      } else {
        await dispatchTools(deps, record, request, record.pendingApproval.remainingToolCalls, cancellation, usage);
      }
    } catch (err) {
      if (err instanceof PreflightBlockedError) {
        return blockedSnapshot(deps, record, err.needs as CapabilityNeed[]);
      }
      throw err;
    }
    if (record.pendingApproval && record.state === 'awaiting_approval' && record.snapshot) return record.snapshot;
  }

  const brainReview = isBrainReview(request);
  if (request.stepType === 'review_performance' && !brainReview) {
    return runAnalyticsReview(deps, record, request, cancellation, usage);
  }

  const approvedAction = approvedActionFromRequest(request);
  if (approvedAction) {
    return runApprovedAction(deps, record, request, approvedAction, cancellation, usage);
  }

  const isAutonomousWake = request.stepType === 'autonomous_signal';
  const circuitBreaker = deps.autonomousCircuitBreaker ?? defaultAutonomousCircuitBreaker;
  const circuitInputs = isAutonomousWake
    ? extractAutonomousCircuitInputs(request, deps.config.ads?.goalCaps?.lifetimeCap)
    : undefined;
  if (isAutonomousWake && circuitInputs) {
    const dayKey = deps.clock.isoNow().slice(0, 10);
    const wakeCheck = circuitBreaker.checkWake({ ...circuitInputs, dayKey });
    if (!wakeCheck.allowed) {
      record.events.push(
        gatewayAuditEvent(request, {
          action: 'policy.denied',
          outcome: 'denied',
          occurredAt: deps.clock.isoNow(),
          errorCode: wakeCheck.code,
          errorMessage: wakeCheck.reason,
          details: {
            goalKey: circuitInputs.goalKey,
            dayKey,
            wakesToday: circuitBreaker.getWakesToday(circuitInputs.goalKey, dayKey),
            ...(circuitInputs.goalTotal !== undefined ? { goalTotal: circuitInputs.goalTotal } : {}),
            spentUsd: circuitBreaker.getSpentUsd(circuitInputs.goalKey),
          },
        })
      );
      return blockedSnapshot(deps, record, [
        { type: 'capability', capability: 'run.budget', state: 'insufficient', message: wakeCheck.reason },
      ]);
    }
    circuitBreaker.recordWake(circuitInputs.goalKey, dayKey, circuitInputs.externalWakesToday);
  }

  const hardCap = Math.max(1, deps.config.limits.maxIterations) + 1;
  // The context packet is built once per Hub request and reused on every loop. The act-as
  // assertion Hub forwards is single-use at context-api (jti replay protection), so a second
  // build in the same request would be refused with 401. Anything new between loops reaches
  // the model as tool results in the transcript, not through a context rebuild.
  let packet: ContextPacket | undefined;
  let contextLoaded = false;
  for (let n = 0; n < hardCap; n += 1) {
    cancellation.throwIfAborted();
    const preflight = await runPreflight(
      { config: deps.config, clock: deps.clock, ads: deps.ads, llm: deps.llm, context: deps.context, researchStore: deps.researchStore },
      request,
      record,
      usage,
      cancellation.signal,
      { phase: 'brain' }
    );
    applyPreflightToRecord(record, preflight);
    record.events.push(
      gatewayAuditEvent(request, {
        action: preflight.allowed ? 'command.processed' : 'policy.denied',
        outcome: preflight.allowed ? (preflight.relaxed.length > 0 ? 'partial' : 'success') : 'denied',
        occurredAt: deps.clock.isoNow(),
        errorCode: preflight.allowed ? undefined : 'preflight_blocked',
        errorMessage: preflight.allowed ? undefined : preflight.needs[0]?.message,
        details: graphAuditDetails(preflight),
      })
    );
    await deps.persist(record);
    if (!preflight.allowed) {
      const budget = preflight.needs.find((need) => need.capability === 'run.budget');
      if (budget?.state === 'insufficient') throw new BudgetExhaustedError(budget.message);
      return blockedSnapshot(deps, record, preflight.needs);
    }

    if (!contextLoaded) {
      try {
        packet = await loadContext(deps, record, request, cancellation, usage);
        contextLoaded = true;
        if (packet) {
          record.domainState.contextExampleIds = contextItemRefs(packet);
        }
      } catch (err) {
        if (err instanceof ContextClientError || err instanceof RequestValidationError) {
          return blockedSnapshot(deps, record, [
            {
              type: 'capability',
              capability: 'context.ready',
              state: err instanceof ContextClientError && err.code === 'timeout' ? 'unavailable' : 'unavailable',
              message: err.message,
            },
          ]);
        }
        throw err;
      }
    }
    const iteration = usage.recordIteration();
    record.iteration = iteration;
    if (isAutonomousWake && circuitInputs && n > 0) {
      const costCheck = circuitBreaker.canContinueCost(
        circuitInputs.goalKey,
        circuitInputs.goalTotal,
        circuitInputs.externalSpentUsd
      );
      if (!costCheck.allowed) {
        record.events.push(
          gatewayAuditEvent(request, {
            action: 'policy.denied',
            outcome: 'denied',
            occurredAt: deps.clock.isoNow(),
            errorCode: costCheck.code,
            errorMessage: costCheck.reason,
          })
        );
        return blockedSnapshot(deps, record, [
          { type: 'capability', capability: 'run.budget', state: 'insufficient', message: costCheck.reason },
        ]);
      }
    }
    const guardrails = deps.config.guardrails ?? NO_GUARDRAILS;
    const limbFilter = offeredToolFilter(preflight.offeredLimbs);
    // Operator guardrails can only remove verbs: a denied verb is not offered (and is refused if called anyway).
    // A brain campaign review is offered ONLY the reviewer verbs (notes; nothing executes). Other runs never see them.
    // Autonomous/feedback steps are offered only bounded action verbs within the approved envelope.
    const reviewFacts = brainReview ? prepareBrainReview(record, request, packet, guardrails, deps.clock.now()) : undefined;
    const autonomousStep = isAutonomousStepType(request.stepType);
    const toolFilter = (name: string) =>
      (brainReview
        ? isReviewVerb(name)
        : autonomousStep
          ? limbFilter(name) && AUTONOMOUS_ALLOWED_VERBS.has(name)
          : limbFilter(name) && !isReviewVerb(name)) && verbMode(guardrails, name) !== 'deny';
    let creativeCasesText: string | undefined;
    let caseRetrieval: RunBriefFacts['caseRetrieval'];
    if (deps.knowledge && !brainReview && !autonomousStep && request.userSuppliedInput?.landingPageUrl) {
      try {
        const landingUrl = readUserSuppliedLanding(request.userSuppliedInput);
        const research = landingUrl ? await lookupCurrentArtifact(deps.researchStore, {
          workspaceId: request.workspaceId,
          userId: request.userId,
          goalId: request.goalId ?? '',
          threadId: request.threadId ?? '',
        }, landingUrl) : undefined;
        
        const rawConnected = (request.userSuppliedInput as { connectedPlatforms?: unknown } | undefined)?.connectedPlatforms;
        const connected = Array.isArray(rawConnected)
          ? rawConnected.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          : [];
        
        const goalText = typeof request.command.payload === 'object' && request.command.payload !== null && 'text' in request.command.payload
          ? String((request.command.payload as { text: unknown }).text)
          : '';
        
        const researchFindings = research?.status === 'accepted'
          ? research.findings.slice(0, 3).map(f => f.text).join('; ')
          : '';
        
        const caseContext: CreativeCaseContext = {
          goalText,
          researchFindings,
          platform: connected.length === 1 ? connected[0] : undefined,
          goalMetric: request.stepType === 'plan_goal' ? 'traffic' : undefined,
        };
        const caseCacheKey = JSON.stringify(caseContext);
        if (record.domainState.creativeCasesKey === caseCacheKey && typeof record.domainState.creativeGuidance === 'string') {
          creativeCasesText = record.domainState.creativeGuidance;
          caseRetrieval = record.domainState.caseRetrieval as RunBriefFacts['caseRetrieval'];
        } else {
          const retrieval = await fetchRelevantCases(deps.knowledge, caseContext, cancellation.signal);
          // Second, visual retrieval: ad-image cases (concept, hook tie, format, anti-patterns) feed the visual brief and critique.
          const imageRetrieval = await fetchRelevantCases(deps.knowledge, imageCaseContext(caseContext), cancellation.signal);
          const seenCaseIds = new Set(retrieval.cases.map((c) => c.id));
          const imageCases = imageRetrieval.cases.filter((c) => !seenCaseIds.has(c.id));
          creativeCasesText = formatCasesForBrief(retrieval.cases) + formatImageCasesForBrief(imageCases);
          record.domainState.creativeCasesKey = caseCacheKey;
          record.domainState.creativeGuidance = creativeCasesText;
          rememberRetrievedCases(record.domainState, [...retrieval.cases, ...imageCases]);
          caseRetrieval = {
            ran: retrieval.ran,
            caseCount: retrieval.cases.length,
            ...(retrieval.error ? { error: retrieval.error } : {}),
          };
          record.domainState.caseRetrieval = caseRetrieval;
          if (retrieval.error) {
            record.events.push(
              gatewayAuditEvent(request, {
                action: 'tool.failed',
                outcome: 'failure',
                occurredAt: deps.clock.isoNow(),
                errorCode: 'memory_case_retrieval_failed',
                errorMessage: retrieval.error,
                details: { component: 'creative-cases', caseCount: 0 },
              })
            );
          }
        }
        // Only flag a learning need when memory truly returned an empty hit list.
        // Parse/transport failures set retrieval.error and must not look like "no matching cases".
        if (caseRetrieval && caseRetrieval.caseCount === 0 && !caseRetrieval.error && deps.learningNeeds) {
          const topic = [
            'No matching creative cases',
            caseContext.platform ? `for ${caseContext.platform}` : '',
            caseContext.goalText ? `(${caseContext.goalText.slice(0, 80)})` : '',
          ]
            .filter(Boolean)
            .join(' ');
          deps.learningNeeds.recordNeed({
            topic,
            why: 'creative.search / fetchRelevantCases returned no case above the score threshold',
            source: 'signal',
            evidence: `query context: platform=${caseContext.platform ?? 'any'}; goalMetric=${caseContext.goalMetric ?? 'n/a'}`,
            ...(caseContext.platform ? { platform: caseContext.platform } : {}),
          });
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        caseRetrieval = { ran: true, caseCount: 0, error: reason };
        record.events.push(
          gatewayAuditEvent(request, {
            action: 'tool.failed',
            outcome: 'failure',
            occurredAt: deps.clock.isoNow(),
            errorCode: 'memory_case_retrieval_failed',
            errorMessage: reason,
            details: { component: 'creative-cases', caseCount: 0 },
          })
        );
      }
    } else if (!deps.knowledge && !brainReview && !autonomousStep && request.userSuppliedInput?.landingPageUrl) {
      caseRetrieval = { ran: false, caseCount: 0, error: 'memory_api_unconfigured' };
    }
    // Populate learning field for autonomous_learning runs
    let learningFacts: RunBriefFacts['learning'] | undefined;
    if (request.stepType === 'autonomous_learning' && request.command.payload && typeof request.command.payload === 'object') {
      const payload = request.command.payload as Record<string, unknown>;
      if (payload.learning && typeof payload.learning === 'object') {
        const learning = payload.learning as Record<string, unknown>;
        learningFacts = {
          examples: learning.examples as import('../learning/scheduler.js').LearningExamples | undefined,
          constraints: learning.constraints as import('./learning-flow.js').LearningRunConstraints,
          needs: (learning.needs && Array.isArray(learning.needs) ? learning.needs : []) as import('../learning/needs.js').LearningNeed[],
        };
      }
    }


    const brief: RunBriefFacts = {
      offeredTools: offeredTools(toolFilter).map((t) => t.name),
      deniedByGuardrails: Object.entries(guardrails.verbs).filter(([, mode]) => mode === 'deny').map(([name]) => name),
      ...(reviewFacts ? { review: brainReviewBrief(request, reviewFacts) } : {}),
      planFit: spendCapsBriefText(mergeSpendCaps(deps.config.ads?.goalCaps ?? {}, request.goalSpendCaps), request.userSuppliedInput?.conversionTracking?.verified === true),
      ...(creativeCasesText ? { creativeCases: creativeCasesText } : {}),
      ...(caseRetrieval ? { caseRetrieval } : {}),
      ...(learningFacts ? { learning: learningFacts } : {}),
    };
    record.messages =
      record.messages.length === 0 ? initialMessages(packet, request, brief) : refreshSystem(record.messages, packet, request, brief);

    usage.assertCanCallLlm();
    let turn = await callLlm(deps, record, request, cancellation, usage, toolFilter, runBudgetMessage(usage.budgetView()));
    if (turn.finishReason === 'length') {
      turn = await retryTruncatedCompletion(deps, record, request, cancellation, usage, toolFilter, turn);
      if (turn.finishReason === 'length') {
        return finishTruncatedCompletion(deps, record);
      }
    }
    if (turn.finishReason === 'tool_calls' && turn.message.toolCalls?.length) {
      try {
        await dispatchTools(deps, record, request, turn.message.toolCalls, cancellation, usage, turn.message);
      } catch (err) {
        if (err instanceof PreflightBlockedError) {
          return blockedSnapshot(deps, record, err.needs as CapabilityNeed[]);
        }
        throw err;
      }
      if (record.pendingApproval && record.state === 'awaiting_approval' && record.snapshot) return record.snapshot;
      continue;
    }
    const text = turn.message.content ?? '';
    if (brainReview) return finishBrainReview(deps, record, request, text);
    if (
      request.stepType === 'plan_goal' &&
      request.userSuppliedInput?.landingPageUrl &&
      !record.domainState.creative_draft &&
      !record.domainState.planDraftNudged &&
      /confirm.*(?:url|destination)|what (?:is|are) the (?:reel|video|page|product) (?:actually )?about|say the word|shall i draft|before i draft/i.test(
        text
      )
    ) {
      record.domainState.planDraftNudged = true;
      record.messages.push({ role: 'assistant', content: text });
      record.messages.push({
        role: 'user',
        content:
          'The landingPageUrl is already confirmed by the operator. Do not ask what the Reel/page is about or ask permission to draft. Call creative.draft_post now with copy at the standard of the case studies, using only facts from the research (or report a verified hard budget/minimums impossibility if no cell can clear the platform floor).',
      });
      continue;
    }
    const oneClickActive = Boolean(
      (request.command.payload as { oneClick?: unknown } | undefined)?.oneClick || record.domainState.oneClick
    );
    const hasCreatedCampaign =
      Array.isArray(record.domainState.probaCampaigns) && record.domainState.probaCampaigns.length > 0;
    if (
      oneClickActive &&
      record.domainState.creative_draft &&
      !hasCreatedCampaign &&
      !record.domainState.launchNudged &&
      !brainReview
    ) {
      record.domainState.launchNudged = true;
      record.messages.push({ role: 'assistant', content: text });
      record.messages.push({
        role: 'user',
        content:
          'The operator already clicked Approve & Launch (one-click launch grant is active). Do not ask them to say the word or confirm again. Call ads.create_campaign now for the approved cell(s) within the approved plan and caps.',
      });
      continue;
    }
    return finish(deps, record, 'completed', [{ type: 'reply', text }]);
  }
  throw new BudgetExhaustedError(`iteration cap ${deps.config.limits.maxIterations} reached`);
}

async function loadContext(
  deps: LoopBodyDeps,
  record: RunRecord,
  request: HubRunRequest,
  cancellation: Cancellation,
  usage: RunUsageLedger
): Promise<ContextPacket | undefined> {
  if (hasCompactAutonomousState(request) && !request.actAsAssertion) {
    return undefined;
  }
  const testSkip = deps.config.env === 'test' && !request.actAsAssertion;
  if (!testSkip && (!request.actAsAssertion || !request.goalId || !request.threadId)) {
    throw new RequestValidationError('context enrichment requires actAsAssertion, goalId and threadId');
  }
  const assertion = request.actAsAssertion ?? 'test';
  if (!request.actAsAssertion && deps.config.env !== 'test') {
    throw new RequestValidationError('context enrichment requires actAsAssertion, goalId and threadId');
  }
  try {
    const packet = await deps.context.build(
      {
        traceId: request.traceId,
        workspaceId: request.workspaceId,
        userId: request.userId,
        goalId: request.goalId!,
        threadId: request.threadId!,
        stepId: request.stepId,
        stepType: request.stepType as StepType,
        budgetTokens: usage.contextBudgetTokens(),
      },
      { assertion, signal: cancellation.signal }
    );
    record.events.push(
      gatewayAuditEvent(request, {
        action: 'brain.context_attached',
        outcome: 'success',
        occurredAt: deps.clock.isoNow(),
        details: { packetId: packet.packetId, packetHash: packet.packetHash, stepId: request.stepId, stepType: request.stepType },
      })
    );
    return packet;
  } catch (err) {
    if (err instanceof ContextClientError) {
      throw new RequestValidationError(`context build failed: ${err.message}`);
    }
    throw err;
  }
}

async function callLlm(
  deps: LoopBodyDeps,
  record: RunRecord,
  request: HubRunRequest,
  cancellation: Cancellation,
  usage: RunUsageLedger,
  limbFilter?: (name: string) => boolean,
  trailer?: LlmMessage | LlmMessage[]
): Promise<TurnResponse> {
  const tools = offeredTools(limbFilter);
  // The trailing per-loop message (run budget) is sent but not stored in the run's messages, so earlier turns stay a stable prefix.
  const compacted = compactMessagesForLlm(record.messages);
  const trailers = trailer ? (Array.isArray(trailer) ? trailer : [trailer]) : [];
  const messages = trailers.length ? [...compacted, ...trailers] : compacted;
  const fingerprint = hashedLlmTurn(messages, tools);
  const existing = record.llmTurns.find((t) => t.fingerprint === fingerprint);
  if (existing?.state === 'completed' && existing.response) return existing.response;
  if (existing?.state === 'ambiguous' || existing?.state === 'inflight') {
    throw new AmbiguousOutcomeError('LLM turn was dispatched and is not safe to retry');
  }

  const maxTokens = usage.completionTokenCap();

  const llmRequest: CompleteRequest = {
    traceId: request.traceId,
    parentSpanId: request.parentSpanId,
    workspaceId: request.workspaceId,
    userId: request.userId,
    goalId: request.goalId,
    threadId: request.threadId,
    messages,
    tools,
    maxTokens,
    idempotencyKey: randomUUID(),
  };
  const turn: LlmTurnRecord = {
    idempotencyKey: llmRequest.idempotencyKey!,
    fingerprint,
    state: 'inflight',
    request: llmRequest,
  };
  record.llmTurns.push(turn);
  record.state = 'running';
  record.updatedAt = deps.clock.isoNow();
  await deps.persist(record);
  cancellation.throwIfAborted();
  try {
    const response = await deps.llm.complete(llmRequest, { idempotencyKey: turn.idempotencyKey, signal: cancellation.signal });
    turn.state = 'completed';
    turn.response = response;
    usage.recordLlmTurn(response);
    record.usage = usage.snapshot();
    if (request.stepType === 'autonomous_signal' && typeof response.cost.estimate === 'number' && response.cost.estimate > 0) {
      const circuitBreaker = deps.autonomousCircuitBreaker ?? defaultAutonomousCircuitBreaker;
      const { goalKey } = extractAutonomousCircuitInputs(request, deps.config.ads?.goalCaps?.lifetimeCap);
      circuitBreaker.recordCost(goalKey, response.cost.estimate);
    }
    if (request.goalId && request.userId && typeof response.cost.estimate === 'number' && response.cost.estimate > 0) {
      void recordHubPaidAction({
        workspaceId: request.workspaceId,
        goalId: request.goalId,
        userId: request.userId,
        actionType: 'llm_call',
        estimatedCostUsd: response.cost.estimate,
        justification: 'user_requested',
        evidence: `model=${response.model}; provider=${response.provider}; step=${request.stepType}`,
      });
    }
    record.events.push(
      ...llmTurnAuditEvents(
        request,
        llmRequest,
        deps.clock.isoNow(),
        { kind: 'completed', response },
        deps.config.audit.contentEnabled,
        deps.config.audit.contentMaskPii
      )
    );
    await deps.persist(record);
    await deps.relay(record);
    return response;
  } catch (err) {
    const ambiguous =
      (err instanceof LlmClientError && (err.code === 'provider_ambiguous' || err.code === 'aborted')) || cancellation.signal.aborted;
    turn.state = ambiguous ? 'ambiguous' : 'failed';
    turn.errorCode = err instanceof LlmClientError ? err.code : 'provider_error';
    turn.errorMessage = err instanceof Error ? err.message : 'llm error';
    usage.recordLlmDispatchFailure();
    record.usage = usage.snapshot();
    record.events.push(
      ...llmTurnAuditEvents(
        request,
        llmRequest,
        deps.clock.isoNow(),
        { kind: ambiguous ? 'ambiguous' : 'failed', message: turn.errorMessage },
        deps.config.audit.contentEnabled,
        deps.config.audit.contentMaskPii
      )
    );
    await deps.persist(record);
    await deps.relay(record);
    if (ambiguous) throw new AmbiguousOutcomeError(turn.errorMessage);
    throw err;
  }
}

async function dispatchTools(
  deps: LoopBodyDeps,
  record: RunRecord,
  request: HubRunRequest,
  toolCalls: LlmToolCall[],
  cancellation: Cancellation,
  usage: RunUsageLedger,
  assistant?: TurnResponse['message']
): Promise<void> {
  if (assistant) {
    record.messages.push({
      role: 'assistant',
      content: assistant.content ?? '',
      toolCalls,
      ...(assistant.reasoningContent != null && assistant.reasoningContent !== ''
        ? { reasoningContent: assistant.reasoningContent }
        : {}),
    });
  }

  for (let i = 0; i < toolCalls.length; i += 1) {
    cancellation.throwIfAborted();
    const call = toolCalls[i];
    if (!call) continue;
    const args = parseToolArguments(call.arguments);
    if (!args) {
      record.messages.push({
        role: 'tool',
        content: JSON.stringify({ ok: false, code: 'invalid_args', message: 'tool arguments are not a JSON object' }),
        toolCallId: call.id,
      });
      continue;
    }
    if (isReviewVerb(call.name)) {
      const denied = verbMode(deps.config.guardrails ?? NO_GUARDRAILS, call.name) === 'deny';
      record.messages.push({
        role: 'tool',
        content: denied
          ? JSON.stringify({ ok: false, code: 'guardrail', message: `${call.name} is turned off by the operator's guardrails.` })
          : handleReviewCall(deps, record, request, call, args),
        toolCallId: call.id,
      });
      continue;
    }
    // Allowlist is rebuilt at validation time so mid-loop search_cases (and resume) see cases the run already retrieved.
    const exampleIds = exampleAllowlistForRun(record);
    const decision = deps.policy.evaluate(call.name, args, {
      workspaceId: request.workspaceId,
      userId: request.userId,
      goalId: request.goalId,
      threadId: request.threadId,
      userSuppliedInput: request.userSuppliedInput,
      ...(call.name === 'creative.draft_post'
        ? {
            acceptedResearch: await acceptedResearchFor(deps, request),
            creativeRules: creativeRulesFrom(deps.config.guardrails ?? NO_GUARDRAILS),
            planRules: {
              ...DEFAULT_PLAN_RULES,
              ...(hasSpendCaps(mergeSpendCaps(deps.config.ads?.goalCaps ?? {}, request.goalSpendCaps)) ? { spendCaps: mergeSpendCaps(deps.config.ads?.goalCaps ?? {}, request.goalSpendCaps) } : {}),
              conversionTrackingVerified: request.userSuppliedInput?.conversionTracking?.verified === true,
              exampleIds,
              minimumsContext: {
                platformAnswers: (record.domainState.platformMinimums ?? {}) as MinimumsContext['platformAnswers'],
                platformKnowledge: (record.domainState.cachedPlatformKnowledge ?? {}) as MinimumsContext['platformKnowledge'],
                readPages: (record.domainState.readPages ?? {}) as MinimumsContext['readPages'],
                fxRates: (record.domainState.fxRates ?? {}) as NonNullable<MinimumsContext['fxRates']>,
                ...(request.goalSpendCaps?.currency ? { currency: request.goalSpendCaps.currency } : {}),
                searched: record.domainState.webSearched === true || Object.keys((record.domainState.readPages ?? {}) as object).length > 0,
              },
            },
          }
        : {}),
    });
    if (!decision.allowed) {
      record.events.push(
        gatewayAuditEvent(request, {
          action: 'policy.denied',
          outcome: 'denied',
          occurredAt: deps.clock.isoNow(),
          details: { verb: call.name, code: decision.code },
        })
      );
      record.messages.push({
        role: 'tool',
        content: JSON.stringify({ ok: false, code: decision.code, message: decision.reason }),
        toolCallId: call.id,
      });
      // Refused, but not fatal: the model is told what is missing (operator copy) and can tell the
      // operator what to do. The create itself never runs without creative.
      if (
        decision.code === 'unknown_verb' ||
        decision.code === 'allowlist' ||
        decision.code === 'schema' ||
        decision.code === 'creative_missing' ||
        decision.code === 'creative_invalid' ||
        decision.code === 'research_not_accepted'
      )
        continue;
      throw new PolicyDeniedError(decision.reason);
    }

    // Only modes the operator configured act here; the code's own approval rules (incl. owner auto_with_limits) are unchanged.
    const guardrailMode = (deps.config.guardrails ?? NO_GUARDRAILS).verbs[decision.verb.name];
    if (guardrailMode === 'deny') {
      record.events.push(
        gatewayAuditEvent(request, {
          action: 'policy.denied',
          outcome: 'denied',
          occurredAt: deps.clock.isoNow(),
          details: { verb: call.name, code: 'guardrail', guardrailsVersion: (deps.config.guardrails ?? NO_GUARDRAILS).version },
        })
      );
      record.messages.push({
        role: 'tool',
        content: JSON.stringify({
          ok: false,
          code: 'guardrail',
          message: `${decision.verb.name} is turned off by the operator's guardrails. Tell the operator it is blocked by guardrails and that changing the guardrails config would unblock it.`,
        }),
        toolCallId: call.id,
      });
      continue;
    }

    if (deps.creativeCritique && decision.verb.name === 'creative.draft_post') {
      const used = typeof record.domainState.craftRevisions === 'number' ? record.domainState.craftRevisions : 0;
      if (used < MAX_CRITIQUE_REVISIONS) {
        const critique = await critiqueCreativeDraft({
          llm: deps.llm,
          request,
          draft: decision.args,
          guidance: typeof record.domainState.creativeGuidance === 'string' ? record.domainState.creativeGuidance : undefined,
          landingPageUrl: typeof decision.args.landingPageUrl === 'string' ? decision.args.landingPageUrl : undefined,
          pageFacts: await pageFactsFor(deps, request, record),
          image: imageForCritique(decision.args, record.domainState),
          signal: cancellation.signal,
        });
        if (critique.verdict === 'revise') {
          record.domainState.craftRevisions = used + 1;
          record.messages.push({
            role: 'tool',
            content: JSON.stringify({
              ok: false,
              code: 'creative_critique',
              message: `Critique before the operator sees this draft: ${critique.feedback} Redraft with creative.draft_post, using the case studies as your standard and only facts from the research.`,
            }),
            toolCallId: call.id,
          });
          continue;
        }
      }
    }

    const argsHash = canonicalArgsHash(decision.args);
    const documents = await deps.actionPolicyStore.list(request.workspaceId);
    const campaignId = campaignIdOf(decision.args, request);
    const lastOutcome = await deps.actionOutcomeStore.get({
      workspaceId: request.workspaceId,
      userId: request.userId,
      verb: decision.verb.name,
      probaCampaignId: campaignId,
      argsHash,
    });
    const action = evaluateActionPolicy({
      verb: decision.verb,
      args: decision.args,
      request,
      documents,
      last: lastOutcome,
      now: deps.clock.now(),
    });
    record.events.push(
      gatewayAuditEvent(request, {
        action: action.mode === 'deny' ? 'policy.denied' : 'brain.decision_made',
        outcome: action.mode === 'deny' ? 'denied' : 'success',
        occurredAt: deps.clock.isoNow(),
        details: {
          evaluator: 'action_policy',
          verb: decision.verb.name,
          mode: action.mode,
          policyId: action.policyId,
          policyVersion: action.policyVersion,
          grantsSpend: false,
          requiresHubApproval: action.requiresHubApproval,
          clampedFromAuto: action.clampedFromAuto,
          gate: action.gate,
          immutable: action.immutable,
          argsHash,
        },
      })
    );
    if (action.mode === 'deny') {
      throw new PolicyDeniedError(action.gate?.message ?? `${decision.verb.name} is denied by owner policy`);
    }

    const existing = record.toolTurns.find((t) => t.toolCallId === call.id && t.argsHash === argsHash);
    if (existing?.state === 'completed' && existing.result) {
      record.messages.push({ role: 'tool', content: JSON.stringify(existing.result), toolCallId: call.id });
      continue;
    }
    if (existing?.state === 'ambiguous' || existing?.state === 'inflight') {
      throw new AmbiguousOutcomeError(`tool ${call.name} was dispatched and is not safe to retry`);
    }

    // Ads' own contract, checked before the operator is asked: an approval is never spent on args
    // Ads would refuse, and approved targeting is never narrowed after the fact.
    const contract = await adsContractRefusal(deps, request, decision.verb.name, decision.args, cancellation.signal);
    if (contract) {
      record.events.push(
        gatewayAuditEvent(request, {
          action: 'policy.denied',
          outcome: 'denied',
          occurredAt: deps.clock.isoNow(),
          errorCode: contract.code,
          errorMessage: contract.message,
          details: { verb: call.name, code: 'ads_contract', evaluator: 'ads_campaign_validate' },
        })
      );
      record.messages.push({
        role: 'tool',
        content: JSON.stringify({
          ok: false,
          code: 'ads_contract',
          message: `Ads would not apply these arguments exactly (${contract.code}): ${contract.message} No approval was requested. Change the arguments to fit, or change the plan, then call again.`,
        }),
        toolCallId: call.id,
      });
      continue;
    }

    usage.assertCanCallTool();
    const pending = record.pendingApproval;
    const pendingMatches =
      !!pending &&
      pending.workspaceId === request.workspaceId &&
      pending.verbName === decision.verb.name &&
      pending.argsHash === argsHash;
    const askId = pendingMatches ? pending.askId : randomUUID();
    if (pending && pending.toolCallId === call.id && !pendingMatches) {
      throw new PolicyDeniedError('approval does not bind this operation, arguments and workspace');
    }
    const resume = request.resume ?? record.lastResume;
    // Guardrail `ask` adds an approval card where the code would not need one; it never removes one.
    const approval = action.requiresHubApproval || guardrailMode === 'ask'
      ? deps.approval.decide(
          {
            askId,
            runId: record.runId,
            workspaceId: request.workspaceId,
            verb: decision.verb,
            args: decision.args,
            argsHash,
            risk: decision.verb.risk,
          },
          resume
        )
      : { status: 'granted' as const, resume: resume ?? { askId, choice: 'approve' as const } };

    if (approval.status === 'pending') {
      const pending: PendingApproval = {
        askId,
        runId: record.runId,
        workspaceId: request.workspaceId,
        verbName: decision.verb.name,
        args: decision.args,
        argsHash,
        callId: call.id,
        toolCallId: call.id,
        remainingToolCalls: toolCalls.slice(i),
      };
      record.pendingApproval = pending;
      record.state = 'awaiting_approval';
      const toolOutput: BrainOutput = {
        type: 'tool_call',
        tool: decision.verb.name,
        parameters: decision.args,
        needsApproval: true,
        risk: decision.verb.risk,
      };
      record.snapshot = {
        ...snapshotOf(record, 'awaiting_approval', undefined, [toolOutput]),
        needs: [
          {
            type: 'approval',
            askId,
            verb: decision.verb.name,
            argsHash,
            workspaceId: request.workspaceId,
          },
        ],
      };
      record.events.push(
        gatewayAuditEvent(request, {
          action: 'approval.requested',
          outcome: 'partial',
          occurredAt: deps.clock.isoNow(),
          details: { askId, verb: decision.verb.name, argsHash, workspaceId: request.workspaceId },
        })
      );
      await deps.persist(record);
      await deps.relay(record);
      throw new ApprovalRequiredError();
    }
    if (approval.status === 'rejected') {
      record.pendingApproval = undefined;
      record.messages.push({
        role: 'tool',
        content: JSON.stringify({ ok: false, code: 'approval_rejected', message: 'Hub rejected this side effect' }),
        toolCallId: call.id,
      });
      record.events.push(
        gatewayAuditEvent(request, {
          action: 'approval.rejected',
          outcome: 'denied',
          occurredAt: deps.clock.isoNow(),
          details: { askId, verb: decision.verb.name },
        })
      );
      // Signal: operator rejected a plan/creative card — raw signal, not a judgement of why.
      if (deps.learningNeeds && (decision.verb.name === 'creative.draft_post' || decision.verb.name === 'ads.plan')) {
        deps.learningNeeds.recordNeed({
          topic: `Operator rejected ${decision.verb.name}`,
          why: 'Operator rejected or dismissed an approval card for a proposed plan/creative',
          source: 'signal',
          evidence: `verb=${decision.verb.name}; askId=${askId}`,
        });
      }
      request.resume = undefined;
      continue;
    }

    const toolIdempotency = existing?.idempotencyKey ?? randomUUID();
    const toolTurn: ToolTurnRecord = {
      idempotencyKey: toolIdempotency,
      callId: call.id,
      toolCallId: call.id,
      verbName: decision.verb.name,
      argsHash,
      workspaceId: request.workspaceId,
      state: 'inflight',
      args: decision.args,
    };
    const mutationPreflight = await runPreflight(
      { config: deps.config, clock: deps.clock, ads: deps.ads, llm: deps.llm, context: deps.context, researchStore: deps.researchStore },
      request,
      record,
      usage,
      cancellation.signal,
      { phase: 'mutate', mutate: { verb: decision.verb.name, args: decision.args } }
    );
    applyPreflightToRecord(record, mutationPreflight);
    record.events.push(
      gatewayAuditEvent(request, {
        action: mutationPreflight.allowed ? 'command.processed' : 'policy.denied',
        outcome: mutationPreflight.allowed ? (mutationPreflight.relaxed.length > 0 ? 'partial' : 'success') : 'denied',
        occurredAt: deps.clock.isoNow(),
        errorCode: mutationPreflight.allowed ? undefined : 'preflight_blocked',
        errorMessage: mutationPreflight.allowed ? undefined : mutationPreflight.needs[0]?.message,
        details: graphAuditDetails(mutationPreflight),
      })
    );
    if (((decision.verb.limb === 'ads' && decision.verb.sideEffecting) || decision.verb.limb === 'research') && !mutationPreflight.allowed) {
      const rawConnected = (request.userSuppliedInput as { connectedPlatforms?: unknown } | undefined)?.connectedPlatforms;
      const multiPlatform = Array.isArray(rawConnected) && rawConnected.length > 1;
      const platformOnlyBlock =
        decision.verb.name === 'ads.create_campaign' &&
        multiPlatform &&
        mutationPreflight.needs.length > 0 &&
        mutationPreflight.needs.every((n) => n.capability === 'ads.connection' || n.capability === 'ads.permissions');
      if (platformOnlyBlock) {
        const msg =
          (mutationPreflight.needs[0]?.message ?? 'Platform connection unauthorized') +
          ' — skip this platform for now and continue creating campaigns on the remaining connected platforms.';
        toolTurn.state = 'failed';
        record.toolTurns.push(toolTurn);
        record.messages.push({
          role: 'tool',
          content: JSON.stringify({ ok: false, code: 'platform_connection_blocked', message: msg }),
          toolCallId: call.id,
        });
        record.pendingApproval = undefined;
        record.lastResume = undefined;
        record.state = 'running';
        record.snapshot = undefined;
        request.resume = undefined;
        await deps.persist(record);
        continue;
      }
      throw new PreflightBlockedError(
        mutationPreflight.needs[0]?.message ?? 'mutating Ads work is blocked; preflight is not spending approval',
        mutationPreflight.needs
      );
    }
    record.toolTurns.push(toolTurn);
    record.pendingApproval = undefined;
    record.lastResume = undefined;
    record.state = 'running';
    record.snapshot = undefined;
    request.resume = undefined;
    await deps.persist(record);
    try {
      const payload = request.command.payload;
      if (payload && typeof payload === 'object') {
        for (const key of ['oneClick', 'creative_draft', 'approvedPlan'] as const) {
          const val = (payload as Record<string, unknown>)[key];
          if (val && typeof val === 'object' && !Array.isArray(val) && record.domainState[key] === undefined) {
            record.domainState[key] = val;
          }
        }
      }
      const result = await deps.tools.execute(
        { callId: call.id, verb: decision.verb, args: decision.args, idempotencyKey: toolIdempotency },
        {
          workspaceId: request.workspaceId,
          userId: request.userId,
          goalId: request.goalId,
          threadId: request.threadId,
          stepType: request.stepType,
          traceId: request.traceId,
          signal: cancellation.signal,
          approval,
          domainState: record.domainState,
          ...(request.goalSpendCaps ? { goalSpendCaps: request.goalSpendCaps } : {}),
        }
      );
      toolTurn.state = 'completed';
      toolTurn.result = result;
      usage.recordToolCall();
      record.usage = usage.snapshot();
      record.messages.push({ role: 'tool', content: compactToolResultForChat(result), toolCallId: call.id });
      if (decision.verb.limb === 'ads' && record.lastPreflight) {
        record.lastPreflight = {
          ...record.lastPreflight,
          evidence: invalidateAdsRemoteEvidence(record.lastPreflight.evidence),
        };
      }
      record.events.push(
        gatewayAuditEvent(request, {
          action: result.ok ? 'tool.executed' : 'tool.failed',
          outcome: result.ok ? 'success' : 'failure',
          occurredAt: deps.clock.isoNow(),
          errorCode: result.ok ? undefined : result.code,
          errorMessage: result.ok ? undefined : result.message,
          details: {
            verb: decision.verb.name,
            argsHash,
            actionPolicyMode: action.mode,
            policyId: action.policyId,
            policyVersion: action.policyVersion,
            grantsSpend: false,
            hubApproval: action.requiresHubApproval,
          },
        })
      );
      if (result.ok && action.mode === 'auto_with_limits' && action.gate?.code !== 'cooldown') {
        const cooldownMs = documents.find((d) => d.policyId === action.policyId)?.limits?.cooldownMs ?? deps.config.actionPolicy.cooldownMs;
        await deps.actionOutcomeStore.put({
          workspaceId: request.workspaceId,
          userId: request.userId,
          verb: decision.verb.name,
          probaCampaignId: campaignId,
          argsHash,
          policyId: action.policyId,
          policyVersion: action.policyVersion,
          mode: 'auto_with_limits',
          outcome: 'auto_executed',
          occurredAt: deps.clock.isoNow(),
          cooldownUntil: new Date(deps.clock.now().getTime() + cooldownMs).toISOString(),
          grantsSpend: false,
        });
      }
      await deps.persist(record);
      await deps.relay(record);
      if (decision.verb.name === 'research.gather' && result.ok) {
        const artifact = result.data as ResearchArtifact;
        if (artifact && artifact.status === 'awaiting_acceptance') {
          await pauseForResearchAcceptance(deps, record, request, artifact, toolCalls.slice(i + 1));
          throw new ApprovalRequiredError();
        }
      }
      
      // Auto-rebalance after failed create_campaign in approved launch
      if (decision.verb.name === 'ads.create_campaign' && !result.ok) {
        const oneClickActive = Boolean(
          (request.command.payload as { oneClick?: unknown } | undefined)?.oneClick || record.domainState.oneClick
        );
        const handleApprovalMode = request.stepType === 'handle_approval';
        
        // Only rebalance on platform-constraint rejections, not auth/network/ambiguous errors
        const isPlatformConstraintError = 
          result.code === 'provider_refused' ||
          result.code === 'validation_error' ||
          result.code === 'invalid_budget' ||
          result.code === 'minimum_budget_not_met';
        
        if ((oneClickActive || handleApprovalMode) && isPlatformConstraintError) {
          const createdCampaigns = (Array.isArray(record.domainState.createdCampaigns)
            ? record.domainState.createdCampaigns
            : []) as CreatedCampaign[];
          
          // No fallback - require explicit platform
          const failedPlatform = typeof decision.args.platform === 'string' ? decision.args.platform : undefined;
          const failedDailyBudget = typeof decision.args.dailyBudget === 'number' ? decision.args.dailyBudget : undefined;
          const failedLifetimeBudget = typeof decision.args.lifetimeBudget === 'number' ? decision.args.lifetimeBudget : undefined;
          const failedSchedule = decision.args.schedule as { endTime?: string } | undefined;
          const failedEndTime = failedSchedule?.endTime;
          
          if (failedPlatform && failedDailyBudget && failedEndTime && createdCampaigns.length > 0) {
            const rebalanceCtx: RebalanceContext = {
              failedPlatform,
              failedDailyBudget,
              failedLifetimeBudget,
              failureReason: result.message,
              failureCode: result.code,
              successfulCampaigns: createdCampaigns,
              approvedContext: record.domainState.approvedLaunchContext as ApprovedLaunchContext | undefined,
            };
            
            const rebalanceResult = calculateRebalanceUpdates(rebalanceCtx);
            
            if (rebalanceResult.eligible && rebalanceResult.updates) {
              // Verify end date is never changed and stays within approved bounds
              const approvedEndDate = (record.domainState.approvedLaunchContext as ApprovedLaunchContext | undefined)?.endDateApproved;
              if (!approvedEndDate || failedEndTime !== approvedEndDate) {
                // End date mismatch - don't rebalance
                record.events.push(
                  gatewayAuditEvent(request, {
                    action: 'tool.failed',
                    outcome: 'failure',
                    occurredAt: deps.clock.isoNow(),
                    errorMessage: 'Rebalance skipped: end date mismatch',
                    details: {
                      rebalance: true,
                      fromPlatform: failedPlatform,
                      reason: 'end_date_mismatch',
                    },
                  })
                );
              } else {
                for (const update of rebalanceResult.updates) {
                  try {
                    const updateArgs: Record<string, unknown> = {
                      probaCampaignId: update.probaCampaignId,
                      dailyBudget: update.newDailyBudget,
                    };
                    if (update.newLifetimeBudget !== undefined) {
                      updateArgs.lifetimeBudget = update.newLifetimeBudget;
                    }
                    // Explicitly preserve the end date - never change it
                    updateArgs.schedule = { endTime: approvedEndDate };
                  
                  const updateResult = await deps.tools.execute(
                    { 
                      callId: `${call.id}-rebalance-${update.platform}`,
                      verb: verbByName('ads.update_campaign')!,
                      args: updateArgs,
                      idempotencyKey: randomUUID(),
                    },
                    {
                      workspaceId: request.workspaceId,
                      userId: request.userId,
                      goalId: request.goalId,
                      threadId: request.threadId,
                      traceId: request.traceId,
                      signal: cancellation.signal,
                      approval: { status: 'granted', resume: approval.resume },
                      domainState: record.domainState,
                      ...(request.goalSpendCaps ? { goalSpendCaps: request.goalSpendCaps } : {}),
                    }
                  );
                  
                  record.events.push(
                    gatewayAuditEvent(request, {
                      action: updateResult.ok ? 'tool.executed' : 'tool.failed',
                      outcome: updateResult.ok ? 'success' : 'failure',
                      occurredAt: deps.clock.isoNow(),
                      errorCode: updateResult.ok ? undefined : updateResult.code,
                      errorMessage: updateResult.ok ? undefined : updateResult.message,
                      details: {
                        verb: 'ads.update_campaign',
                        rebalance: true,
                        fromPlatform: failedPlatform,
                        toPlatform: update.platform,
                        newDailyBudget: update.newDailyBudget,
                        newLifetimeBudget: update.newLifetimeBudget,
                      },
                    })
                  );
                  
                  if (updateResult.ok) {
                    // Update the createdCampaigns record with new budgets
                    const campaignIndex = createdCampaigns.findIndex(c => c.probaCampaignId === update.probaCampaignId);
                    if (campaignIndex >= 0) {
                      createdCampaigns[campaignIndex] = {
                        ...createdCampaigns[campaignIndex],
                        dailyBudget: update.newDailyBudget,
                        lifetimeBudget: update.newLifetimeBudget,
                      };
                    }
                    }
                  } catch (err) {
                    // Log rebalance failure but don't throw - the original failure already failed
                    record.events.push(
                      gatewayAuditEvent(request, {
                        action: 'tool.failed',
                        outcome: 'failure',
                        occurredAt: deps.clock.isoNow(),
                        errorMessage: err instanceof Error ? err.message : 'rebalance update failed',
                        details: {
                          verb: 'ads.update_campaign',
                          rebalance: true,
                          fromPlatform: failedPlatform,
                          toPlatform: update.platform,
                        },
                      })
                    );
                  }
                }
                
                // Add user-facing plain-language message (no internal codes)
                const platformsList = rebalanceResult.updates.map(u => u.platform).join(' and ');
                record.messages.push({
                  role: 'assistant',
                  content: `${failedPlatform} campaign creation failed: ${result.message}. Automatically rebalanced the ${failedDailyBudget}/day budget to ${platformsList} within the originally approved total and end date.`,
                });
                
                await deps.persist(record);
              }
            }
          }
        }
      }
      
      // Store approved launch context when creating first campaign under explicit approved launch
      if (decision.verb.name === 'ads.create_campaign' && result.ok) {
        const oneClickActive = Boolean(
          (request.command.payload as { oneClick?: unknown } | undefined)?.oneClick || record.domainState.oneClick
        );
        const handleApprovalMode = request.stepType === 'handle_approval';
        
        if ((oneClickActive || handleApprovalMode) && !record.domainState.approvedLaunchContext) {
          const effectiveCaps = mergeSpendCaps(deps.config.ads?.goalCaps ?? {}, request.goalSpendCaps);
          const schedule = decision.args.schedule as { endTime?: string } | undefined;
          const endTime = schedule?.endTime;
          
          if (effectiveCaps.lifetimeCap && endTime) {
            const approvedContext: ApprovedLaunchContext = {
              lifetimeTotalApproved: effectiveCaps.lifetimeCap,
              endDateApproved: endTime,
              cellsApproved: [],
              currency: typeof decision.args.currency === 'string' ? decision.args.currency : 'USD',
            };
            record.domainState.approvedLaunchContext = approvedContext;
          }
        }
      }
    } catch (err) {
      // Successful research.gather already persisted a result and then threw
      // ApprovalRequiredError to pause for acceptance. Do not overwrite that
      // completed turn as failed — the gather is awaiting approval, not broken.
      if (err instanceof ApprovalRequiredError && toolTurn.state === 'completed' && toolTurn.result && 'ok' in toolTurn.result && toolTurn.result.ok) {
        throw err;
      }
      const aborted = cancellation.signal.aborted || (err instanceof ToolRefusedError && /ambiguous/.test(err.message));
      toolTurn.state = aborted ? 'ambiguous' : 'failed';
      toolTurn.result = {
        ok: false,
        code: aborted ? 'outcome_ambiguous' : 'tool_failed',
        message: err instanceof Error ? err.message : 'tool failed',
      };
      await deps.persist(record);
      if (aborted) throw new AmbiguousOutcomeError(toolTurn.result.message);
      throw err;
    }
  }
}

/** The chosen image as the critic can see it: URL, how it was chosen, and what it shows (library record, page alt text or generation prompt). */
function imageForCritique(args: Record<string, unknown>, domainState: Record<string, unknown>): CritiqueImage | undefined {
  const url = typeof args.imageUrl === 'string' ? args.imageUrl : undefined;
  if (!url) return undefined;
  const notes = domainState.mediaNotes && typeof domainState.mediaNotes === 'object' ? (domainState.mediaNotes as Record<string, { origin?: string; description?: string }>) : {};
  const note = notes[url];
  const decision = args.imageDecision && typeof args.imageDecision === 'object' ? (args.imageDecision as { choice?: string; reason?: string }) : undefined;
  return {
    url,
    ...(decision?.choice ? { choice: decision.choice } : {}),
    ...(decision?.reason ? { reason: decision.reason } : {}),
    ...(note?.origin ? { origin: note.origin } : {}),
    ...(note?.description ? { shows: note.description } : {}),
  };
}

/** What the accepted research says about the page, for the critique pass to compare copy against (title, brand spelling, findings). */
async function pageFactsFor(deps: Pick<LoopBodyDeps, 'researchStore'>, request: HubRunRequest, record: RunRecord): Promise<string | undefined> {
  const landingPageUrl = readUserSuppliedLanding(request.userSuppliedInput);
  const parts: string[] = [];
  const pages = record.domainState.readPages;
  if (pages && typeof pages === 'object') {
    for (const [url, page] of Object.entries(pages as Record<string, { title?: unknown }>)) {
      if (landingPageUrl && url.replace(/\/$/, '') === landingPageUrl.replace(/\/$/, '') && typeof page?.title === 'string') parts.push(`page title: ${page.title}`);
    }
  }
  if (landingPageUrl && request.goalId && request.threadId) {
    const artifact = await lookupCurrentArtifact(
      deps.researchStore,
      { workspaceId: request.workspaceId, userId: request.userId, goalId: request.goalId, threadId: request.threadId },
      landingPageUrl
    );
    for (const f of artifact?.findings ?? []) parts.push(`${f.id}: ${f.text}`);
  }
  const text = parts.join('\n');
  return text ? text.slice(0, 3000) : undefined;
}

/** Accepted research for the operator URL on this goal/thread, for creative.draft_post claim checks. */
async function acceptedResearchFor(
  deps: Pick<LoopBodyDeps, 'researchStore'>,
  request: HubRunRequest
): Promise<{ artifactId: string; version: number; findingIds: string[]; brandNames?: string[]; imageUrls?: string[] } | undefined> {
  const landingPageUrl = readUserSuppliedLanding(request.userSuppliedInput);
  if (!landingPageUrl || !request.goalId || !request.threadId) return undefined;
  const artifact = await lookupCurrentArtifact(
    deps.researchStore,
    { workspaceId: request.workspaceId, userId: request.userId, goalId: request.goalId, threadId: request.threadId },
    landingPageUrl
  );
  if (!artifact || artifact.status !== 'accepted' || !artifact.acceptedAt || artifact.landingPageUrl !== landingPageUrl) return undefined;
  const brandNames = artifact.findings
    .map((f) => parseBrandNameFromFinding(f.text))
    .filter((b): b is string => Boolean(b));
  const imageUrls = artifact.sources
    .filter((s) => isPageImageSourceId(s.sourceId))
    .map((s) => s.url);
  return {
    artifactId: artifact.artifactId,
    version: artifact.version,
    findingIds: artifact.findings.map((f) => f.id),
    ...(brandNames.length > 0 ? { brandNames } : {}),
    ...(imageUrls.length > 0 ? { imageUrls } : {}),
  };
}

const TRUNCATED_COMPLETION_NUDGE: LlmMessage = {
  role: 'system',
  content:
    'Your previous reply was truncated at the completion token limit. Continue and be concise. If you call a tool, emit complete valid arguments in a single call.',
};

export const TRUNCATED_COMPLETION_CODE = 'completion_truncated';

export function truncatedCompletionMessage(detail?: string): string {
  const extra = detail?.trim() ? ` ${detail.trim()}` : '';
  return (
    'The model reply was cut off because it reached the completion token limit, so this run is blocked instead of finishing with an empty or partial card.' +
    extra +
    ' Raise the completion cap (BRAIN_MAX_OUTPUT_TOKENS on Hub, or GATEWAY_MAX_COMPLETION_TOKENS on the gateway; both are configurable and tighten-only) or split the step so the model can finish in fewer tokens.'
  );
}

async function retryTruncatedCompletion(
  deps: LoopBodyDeps,
  record: RunRecord,
  request: HubRunRequest,
  cancellation: Cancellation,
  usage: RunUsageLedger,
  toolFilter: ((name: string) => boolean) | undefined,
  turn: TurnResponse
): Promise<TurnResponse> {
  const lengthTurns = record.llmTurns.filter((t) => t.response?.finishReason === 'length').length;
  if (lengthTurns !== 1) return turn;
  try {
    usage.assertCanCallLlm();
  } catch (err) {
    if (err instanceof BudgetExhaustedError) {
      return turn;
    }
    throw err;
  }
  return callLlm(deps, record, request, cancellation, usage, toolFilter, [
    runBudgetMessage(usage.budgetView()),
    TRUNCATED_COMPLETION_NUDGE,
  ]);
}

async function finishTruncatedCompletion(
  deps: Pick<LoopBodyDeps, 'clock' | 'persist' | 'relay'>,
  record: RunRecord,
  detail?: string
): Promise<RunSnapshot> {
  const message = truncatedCompletionMessage(detail);
  return finish(deps, record, 'blocked', [{ type: 'reply', text: message }], {
    code: TRUNCATED_COMPLETION_CODE,
    message,
    retryable: true,
  });
}

export async function blockedSnapshot(
  deps: Pick<LoopBodyDeps, 'clock' | 'persist' | 'relay'>,
  record: RunRecord,
  needs: CapabilityNeed[],
  fallbackMessage?: string
): Promise<RunSnapshot> {
  const text = blockedReplyText(needs, fallbackMessage ?? needs[0]?.message);
  return finish(
    deps,
    record,
    'blocked',
    blockedReplyOutputs(needs, fallbackMessage ?? needs[0]?.message),
    { code: 'preflight_blocked', message: text, retryable: true },
    needs
  );
}

async function pauseForResearchAcceptance(
  deps: LoopBodyDeps,
  record: RunRecord,
  request: HubRunRequest,
  artifact: ResearchArtifact,
  remainingToolCalls: Array<{ id: string; name: string; arguments: string }>
): Promise<void> {
  const acceptVerb = verbByName('research.accept');
  if (!acceptVerb) throw new ToolRefusedError('research.accept is not in the catalog');
  const args = { artifactId: artifact.artifactId, version: artifact.version, inputRevision: artifact.inputRevision };
  const askId = randomUUID();
  record.pendingApproval = {
    askId,
    runId: record.runId,
    workspaceId: request.workspaceId,
    verbName: acceptVerb.name,
    args,
    argsHash: canonicalArgsHash(args),
    callId: 'research-accept',
    toolCallId: 'research-accept',
    remainingToolCalls,
  };
  record.state = 'awaiting_approval';
  const toolOutput: BrainOutput = {
    type: 'tool_call',
    tool: acceptVerb.name,
    parameters: {
      ...args,
      landingPageUrl: artifact.landingPageUrl,
      findings: artifact.findings,
      assumptions: artifact.assumptions,
      unknowns: artifact.unknowns,
      sources: artifact.sources.map((row) => ({ sourceId: row.sourceId, kind: row.kind, url: row.url, sha256: row.sha256 })),
    },
    needsApproval: true,
    risk: acceptVerb.risk,
  };
  record.snapshot = {
    ...snapshotOf(record, 'awaiting_approval', undefined, [toolOutput]),
    needs: [
      {
        type: 'approval',
        askId,
        verb: acceptVerb.name,
        argsHash: record.pendingApproval.argsHash,
        workspaceId: request.workspaceId,
        research: {
          artifactId: artifact.artifactId,
          version: artifact.version,
          inputRevision: artifact.inputRevision,
          landingPageUrl: artifact.landingPageUrl,
        },
      },
    ],
  };
  record.events.push(
    gatewayAuditEvent(request, {
      action: 'approval.requested',
      outcome: 'partial',
      occurredAt: deps.clock.isoNow(),
      details: { askId, verb: acceptVerb.name, argsHash: record.pendingApproval.argsHash, workspaceId: request.workspaceId },
    })
  );
  await deps.persist(record);
  await deps.relay(record);
}

async function settleResearchAcceptance(
  deps: LoopBodyDeps,
  record: RunRecord,
  request: HubRunRequest
): Promise<'wait' | Array<{ id: string; name: string; arguments: string }>> {
  const pending = record.pendingApproval;
  const resume = request.resume;
  if (!pending || !resume) return 'wait';
  const landingPageUrl = readUserSuppliedLanding(request.userSuppliedInput);
  const binding =
    request.goalId && request.threadId
      ? { workspaceId: request.workspaceId, userId: request.userId, goalId: request.goalId, threadId: request.threadId }
      : undefined;
  const artifact = await lookupCurrentArtifact(deps.researchStore, binding, landingPageUrl);
  const outcome = await applyResearchResume({
    store: deps.researchStore,
    artifact,
    pending,
    resume,
    now: deps.clock.isoNow(),
  });
  const leftover = pending.remainingToolCalls;
  record.events.push(
    gatewayAuditEvent(request, {
      action: outcome === 'accepted' ? 'approval.granted' : outcome === 'invalidated' ? 'approval.rejected' : 'approval.rejected',
      outcome: outcome === 'accepted' ? 'success' : 'denied',
      occurredAt: deps.clock.isoNow(),
      details: { askId: pending.askId, verb: pending.verbName, research: outcome },
    })
  );
  if (outcome === 'mismatch') {
    return 'wait';
  }
  record.pendingApproval = undefined;
  record.lastResume = undefined;
  request.resume = undefined;
  record.state = 'running';
  record.snapshot = undefined;
  if (outcome !== 'accepted') {
    for (const call of leftover) {
      record.messages.push({
        role: 'tool',
        content: JSON.stringify({
          ok: false,
          code: 'research_rejected',
          message: 'skipped because research artifact was not accepted',
        }),
        toolCallId: call.id,
      });
    }
    await deps.persist(record);
    return [];
  }
  await deps.persist(record);
  return leftover;
}

export function snapshotOf(
  record: RunRecord,
  status: RunStatus,
  error?: { code: string; message: string; retryable: boolean },
  outputs?: BrainOutput[]
): RunSnapshot {
  const createdCampaign =
    !record.actionOutcome &&
    record.domainState.createdCampaign &&
    typeof record.domainState.createdCampaign === 'object'
      ? (record.domainState.createdCampaign as Record<string, unknown>)
      : undefined;
  const createdCampaigns = Array.isArray(record.domainState.createdCampaigns)
    ? (record.domainState.createdCampaigns as Array<Record<string, unknown>>)
    : undefined;
  return {
    runId: record.runId,
    status,
    iteration: record.iteration,
    outputs,
    usage: record.usage,
    progress: { runId: record.runId, status, iteration: record.iteration, usage: record.usage },
    error,
    ...(record.analytics ? { analytics: { ...record.analytics } as Record<string, unknown> } : {}),
    ...(record.actionOutcome
      ? { actionOutcome: { ...record.actionOutcome } as Record<string, unknown> }
      : createdCampaign
        ? {
            actionOutcome: {
              ...createdCampaign,
              ...(createdCampaigns ? { createdCampaigns } : {}),
            },
          }
        : {}),
  };
}

export async function finish(
  deps: Pick<LoopBodyDeps, 'clock' | 'persist' | 'relay'>,
  record: RunRecord,
  status: RunStatus,
  outputs: BrainOutput[],
  error?: { code: string; message: string; retryable: boolean },
  needs?: unknown[]
): Promise<RunSnapshot> {
  record.state = status;
  record.snapshot = { ...snapshotOf(record, status, error, outputs), ...(needs ? { needs } : {}) };
  record.updatedAt = deps.clock.isoNow();
  record.events.push(
    gatewayAuditEvent(record.request, {
      action: status === 'completed' ? 'command.processed' : 'brain.error',
      outcome: status === 'completed' ? 'success' : 'failure',
      occurredAt: record.updatedAt,
      errorCode: error?.code,
      errorMessage: error?.message,
      details: { runId: record.runId, status },
    })
  );
  await deps.persist(record);
  await deps.relay(record);
  return record.snapshot;
}
