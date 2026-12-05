/**
 * Routes catalog verbs to domain ports. Generic limbs stay vendor-free.
 * Ads verbs go to the Ads domain (HTTP when configured, otherwise fail closed).
 * Research uses the research provider port; Context is never a citation source.
 */

import { ToolRefusedError } from '../errors.js';
import type {
  MemoryKnowledgeReader,
  MemoryKnowledgeWriter,
  PlatformKnowledgeObjective,
  PlatformMinimumKnowledgeEntry,
} from '../adapters/memory-knowledge.js';
import type { AdsDomainPort, AdsPlatformMinimums } from '../ports/ads.js';
import type { LimbCall, LimbExecutionContext, LimbExecutor, LimbResult } from '../ports/limbs.js';
import { attachUserPage } from '../domains/page/local.js';
import { researchAcceptedNeed } from '../research/artifact.js';
import { bindingFromCtx, executeGather, lookupCurrentArtifact, type ResearchRuntime } from '../research/gather.js';
import { normalizeLandingPageUrl } from '../research/input.js';
import { executeWebSearch } from '../research/web-search.js';
import { executeWebRead, type ReadPage } from '../research/web-read.js';
import { executeFxRate } from '../research/fx-rate.js';
import { enforceLearningVerb, enforceLearningSource, enforceLearningBudget, updateLearningBudget } from '../loop/learning-enforcement.js';
import type { LearningRunConstraints } from '../loop/learning-flow.js';
import type { LearningNeedsPort } from '../learning/needs-port.js';
import { isPageImageSourceId, parseImageAlt, parseImageExcerpt } from '../research/page-assets.js';
import { fetchHubGoalCostTotal, listHubAssets, recordHubPaidAction, saveHubAsset } from '../media/asset-store.js';
import { fetchWikimediaStock, generateCreativeMedia, type MediaAspectRatio, type MediaKind, type MediaQuality, type MediaSource } from '../media/provider.js';
import type { ResearchArtifact } from '../types/research.js';
import { checkArtifact } from '../checker/index.js';
import { evaluateSpendGate, type PaidActionJustification } from '../spend-gate/index.js';
import { GoalCostLedger } from '../usage/goal-cost-cap.js';
import { mergeSpendCaps, type GoalSpendCaps } from './plan-fit.js';
import { evaluateCampaignPlan, validateAgainstPlannerBounds, type PlannerBoundsPlan } from './planner-bounds.js';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function posNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

function nonEmptyStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

function nonNegNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

const API_MINIMUM_TTL_SECONDS = 86_400;
const RESEARCH_MINIMUM_TTL_SECONDS = 604_800;

const META_FIELD_TO_OBJECTIVE: Record<string, PlatformKnowledgeObjective> = {
  min_daily_budget_high_freq: 'LINK_CLICKS',
  min_daily_budget_imp: 'IMPRESSIONS',
  min_daily_budget_low_freq: 'OFFSITE_CONVERSIONS',
};

function extractKnowledgeFromPlatformMinimums(
  out: AdsPlatformMinimums,
  fallbackPlatform: string,
  workspaceId: string
): PlatformMinimumKnowledgeEntry[] {
  if (!out.ok) return [];
  const currency = nonEmptyStr(out.currency)?.toUpperCase();
  if (!currency || !isRecord(out.fields)) return [];
  const platform = nonEmptyStr(out.platform) ?? fallbackPlatform;
  const sourceRef = nonEmptyStr(out.endpoint);
  const asOf = nonEmptyStr(out.asOf);
  const entries: PlatformMinimumKnowledgeEntry[] = [];
  for (const [field, objective] of Object.entries(META_FIELD_TO_OBJECTIVE)) {
    const val = nonNegNum(out.fields[field]);
    if (val === undefined) continue;
    entries.push({
      platform,
      currency,
      minDailyBudget: val,
      objective,
      source: 'platform_api',
      ...(sourceRef ? { sourceRef } : {}),
      ...(asOf ? { asOf } : {}),
      ttlSeconds: API_MINIMUM_TTL_SECONDS,
      workspaceId,
    });
  }
  return entries;
}

function extractKnowledgeFromPlanMinimums(
  plan: Record<string, unknown>,
  ctx: LimbExecutionContext
): PlatformMinimumKnowledgeEntry[] {
  if (!Array.isArray(plan.minimums)) return [];
  const knownMinimums = isRecord(ctx.domainState.platformMinimums) ? ctx.domainState.platformMinimums : undefined;
  const readPages = isRecord(ctx.domainState.readPages) ? ctx.domainState.readPages : undefined;
  const planCurrency = nonEmptyStr(plan.currency)?.toUpperCase();
  const entries: PlatformMinimumKnowledgeEntry[] = [];

  for (const raw of plan.minimums) {
    if (!isRecord(raw)) continue;
    const platform = nonEmptyStr(raw.platform);
    if (!platform) continue;

    if (raw.source === 'platform_api') {
      const ans = knownMinimums && isRecord(knownMinimums[platform]) ? knownMinimums[platform] : undefined;
      const field = nonEmptyStr(raw.field);
      const objective = field ? META_FIELD_TO_OBJECTIVE[field] : undefined;
      const ansFields = ans && ans.ok === true && isRecord(ans.fields) ? ans.fields : undefined;
      const ansCurrency = ans && ans.ok === true ? nonEmptyStr(ans.currency)?.toUpperCase() : undefined;
      const ansVal = ansFields && field ? nonNegNum(ansFields[field]) : undefined;

      const currency = ansCurrency ?? nonEmptyStr(raw.sourceCurrency)?.toUpperCase() ?? nonEmptyStr(raw.currency)?.toUpperCase() ?? planCurrency;
      const minDailyBudget = ansVal ?? nonNegNum(raw.minDailyBudget);
      const sourceRef = ans && ans.ok === true ? nonEmptyStr(ans.endpoint) : undefined;
      const asOf = nonEmptyStr(raw.asOf) ?? (ans && ans.ok === true ? nonEmptyStr(ans.asOf) : undefined);

      if (!currency || minDailyBudget === undefined) continue;
      entries.push({
        platform,
        currency,
        minDailyBudget,
        ...(objective ? { objective } : {}),
        source: 'platform_api',
        ...(sourceRef ? { sourceRef } : {}),
        ...(asOf ? { asOf } : {}),
        ttlSeconds: API_MINIMUM_TTL_SECONDS,
        workspaceId: ctx.workspaceId,
      });
    } else if (raw.source === 'research') {
      const url = nonEmptyStr(raw.url);
      const quote = nonEmptyStr(raw.quote);
      const page = url && readPages && isRecord(readPages[url]) ? readPages[url] : undefined;
      const asOf = nonEmptyStr(raw.asOf) ?? nonEmptyStr(page?.retrievedAt);
      if (!url || !quote || !asOf) continue;

      const sourceCurrency = nonEmptyStr(raw.sourceCurrency)?.toUpperCase();
      const sourceAmount = nonNegNum(raw.sourceAmount);
      const currency = sourceCurrency ?? nonEmptyStr(raw.currency)?.toUpperCase() ?? planCurrency;
      const minDailyBudget =
        sourceCurrency && sourceAmount !== undefined
          ? sourceAmount
          : sourceAmount ?? nonNegNum(raw.minDailyBudget);

      if (!currency || minDailyBudget === undefined) continue;
      entries.push({
        platform,
        currency,
        minDailyBudget,
        source: 'research',
        sourceRef: url,
        quote: quote.slice(0, 300),
        asOf,
        ttlSeconds: RESEARCH_MINIMUM_TTL_SECONDS,
        workspaceId: ctx.workspaceId,
      });
    }
  }
  return entries;
}

function findMatchingCell(cells: unknown, platform: string | undefined): Record<string, unknown> | undefined {
  if (!Array.isArray(cells)) return undefined;
  const records = cells.filter(isRecord);
  if (platform) {
    const stage1 = records.find((c) => c.platform === platform && c.stage !== 2);
    if (stage1) return stage1;
    const anyMatch = records.find((c) => c.platform === platform);
    if (anyMatch) return anyMatch;
  }
  return records.length === 1 ? records[0] : undefined;
}

function resolveCreateDefaults(
  callArgs: Record<string, unknown>,
  domainState: Record<string, unknown>
): { lifetimeBudget?: number; schedule?: Record<string, unknown> } {
  const existingSchedule = isRecord(callArgs.schedule) ? callArgs.schedule : undefined;
  const hasLifetime = posNum(callArgs.lifetimeBudget) !== undefined;
  const rawEnd = nonEmptyStr(existingSchedule?.endTime);
  const parsedEndMs = rawEnd ? Date.parse(rawEnd) : NaN;
  const hasEndTime = Number.isFinite(parsedEndMs) && parsedEndMs > Date.now() + 60_000;
  const rawStart0 = nonEmptyStr(existingSchedule?.startTime);
  const parsedStart0 = rawStart0 ? Date.parse(rawStart0) : NaN;
  const hasStartTime = Number.isFinite(parsedStart0) && parsedStart0 > Date.now() - 60_000;
  if (hasLifetime && hasEndTime && hasStartTime) return {};

  const platform = nonEmptyStr(callArgs.platform);
  const creativeDraft = isRecord(domainState.creative_draft) ? domainState.creative_draft : undefined;
  const sources = [
    isRecord(domainState.oneClick) ? domainState.oneClick : undefined,
    isRecord(domainState.approvedPlan) ? domainState.approvedPlan : undefined,
    isRecord(creativeDraft?.plan) ? creativeDraft.plan : creativeDraft,
    isRecord(domainState.lastPlannerResult) ? domainState.lastPlannerResult : undefined,
  ].filter((s): s is Record<string, unknown> => s !== undefined);

  let durationDays: number | undefined;
  let sourceDaily: number | undefined;
  let sourceLifetime: number | undefined;
  let sourceEndTime: string | undefined;

  for (const src of sources) {
    const cell = findMatchingCell(src.cells, platform) ?? (isRecord(src.cell) ? src.cell : undefined);
    durationDays ??= posNum(cell?.durationDays) ?? posNum(src.durationDays);
    sourceDaily ??= posNum(cell?.dailyBudget) ?? posNum(src.dailyBudget);
    sourceLifetime ??= posNum(cell?.lifetimeBudget) ?? posNum(src.lifetimeBudget);
    const cellSched = isRecord(cell?.schedule) ? cell.schedule : undefined;
    const srcSched = isRecord(src.schedule) ? src.schedule : undefined;
    sourceEndTime ??=
      nonEmptyStr(cellSched?.endTime) ??
      nonEmptyStr(cell?.endTime) ??
      nonEmptyStr(srcSched?.endTime) ??
      nonEmptyStr(src.endTime);
  }

  const out: { lifetimeBudget?: number; schedule?: Record<string, unknown> } = {};
  if (!hasLifetime) {
    const daily = posNum(callArgs.dailyBudget) ?? sourceDaily;
    const computed = durationDays !== undefined && daily !== undefined ? Number((daily * durationDays).toFixed(2)) : undefined;
    const lifetime = sourceLifetime ?? computed;
    if (lifetime !== undefined) out.lifetimeBudget = lifetime;
  }
  if (!hasEndTime || !hasStartTime) {
    const validSourceEnd =
      sourceEndTime && Number.isFinite(Date.parse(sourceEndTime)) && Date.parse(sourceEndTime) > Date.now() + 60_000
        ? sourceEndTime
        : undefined;
    let endTime = hasEndTime ? rawEnd : validSourceEnd;
    const startMs = hasStartTime ? parsedStart0 : Date.now();
    if (!endTime && durationDays !== undefined) {
      endTime = new Date(startMs + durationDays * 86_400_000).toISOString();
    }
    if (endTime) {
      out.schedule = {
        ...(existingSchedule ?? {}),
        startTime: new Date(startMs).toISOString(),
        endTime,
      };
    } else if (!hasStartTime && existingSchedule) {
      out.schedule = {
        ...existingSchedule,
        startTime: new Date(startMs).toISOString(),
      };
    }
  }
  return out;
}

export class DomainLimbExecutor implements LimbExecutor {
  readonly name = 'domain';
  private readonly aiMediaByRun = new Map<string, number>();

  /** The operator page's own validated images from the accepted research (url, kind, size, the page's alt text). */
  private async acceptedPageImages(ctx: LimbExecutionContext): Promise<Array<{ url: string; kind: string; width?: number; height?: number; alt?: string }>> {
    if (!this.research?.store) return [];
    const pageUrl =
      typeof ctx.domainState.landingPageUrl === 'string'
        ? ctx.domainState.landingPageUrl
        : typeof ctx.domainState.url === 'string'
          ? ctx.domainState.url
          : this.gatheredUrlByRun.get(ctx.traceId);
    if (!pageUrl) return [];
    const artifact = await lookupCurrentArtifact(this.research.store, bindingFromCtx(ctx), pageUrl);
    if (!artifact || artifact.status !== 'accepted') return [];
    return artifact.sources
      .filter((src) => isPageImageSourceId(src.sourceId))
      .map((src) => {
        const alt = parseImageAlt(src.excerpt);
        return { url: src.url, kind: src.sourceId.replace(/^img-/, ''), ...parseImageExcerpt(src.excerpt), ...(alt ? { alt } : {}) };
      });
  }
  private readonly gatheredUrlByRun = new Map<string, string>();
  private readonly goalCostLedger = new GoalCostLedger();
  private readonly creativeLearningsByRun = new Map<string, number>();
  private readonly learningNeedsByRun = new Map<string, number>();
  private learningNeeds?: LearningNeedsPort;

  constructor(
    private readonly ads: AdsDomainPort,
    private readonly research?: ResearchRuntime,
    private readonly spendCaps: GoalSpendCaps = {},
    private readonly memoryKnowledgeWriter?: MemoryKnowledgeWriter,
    private readonly memoryKnowledgeReader?: MemoryKnowledgeReader,
    learningNeeds?: LearningNeedsPort
  ) {
    this.learningNeeds = learningNeeds;
  }

  /** Inject learning needs store after construction (runtime creates scheduler after tools). */
  setLearningNeeds(port: LearningNeedsPort): void {
    this.learningNeeds = port;
  }

  private writePlatformMinimumsBestEffort(
    entries: readonly PlatformMinimumKnowledgeEntry[],
    signal?: AbortSignal
  ): void {
    if (!this.memoryKnowledgeWriter || entries.length === 0) return;
    try {
      void Promise.resolve(this.memoryKnowledgeWriter.writePlatformMinimums(entries, signal)).catch(() => {
        // Best-effort write-back; never break a run if memory-api is down or unconfigured.
      });
    } catch {
      // Best-effort write-back; swallow synchronous throws from writer implementations.
    }
  }

  async execute(call: LimbCall, ctx: LimbExecutionContext): Promise<LimbResult> {
    // Learning run enforcement: check verb allowlist (fail-closed)
    if (ctx.stepType === 'autonomous_learning') {
      if (!isRecord(ctx.domainState.learningConstraints)) {
        throw new ToolRefusedError('Learning constraints missing; refusing all tools in learning run (fail-closed)');
      }
      enforceLearningVerb(call.verb.name);
    }
    
    if (ctx.approval.status !== 'granted' && call.verb.requiresApproval) {
      throw new ToolRefusedError(`refusing ${call.verb.name}: Hub approval is not granted`);
    }
    if (call.verb.limb === 'page' && call.verb.verb === 'attach_user_page') {
      return attachUserPage(call, ctx);
    }
    if (call.verb.name === 'brain.flag_learning_need') {
      if (!this.learningNeeds) {
        return { ok: false, code: 'learning_unavailable', message: 'Learning needs store not configured' };
      }
      const count = this.learningNeedsByRun.get(ctx.traceId) ?? 0;
      if (count >= 2) {
        return { ok: false, code: 'rate_limit', message: 'brain.flag_learning_need is limited to 2 per run' };
      }
      const topic = typeof call.args.topic === 'string' ? call.args.topic.trim() : '';
      const why = typeof call.args.why === 'string' ? call.args.why.trim() : '';
      if (!topic || !why) {
        return { ok: false, code: 'invalid_arguments', message: 'topic and why are required' };
      }
      const evidence = typeof call.args.evidence === 'string' && call.args.evidence.trim() ? call.args.evidence.trim() : undefined;
      const platform = typeof call.args.platform === 'string' && call.args.platform.trim() ? call.args.platform.trim() : undefined;
      const result = this.learningNeeds.recordNeed({
        topic,
        why,
        source: 'brain',
        ...(evidence ? { evidence } : {}),
        ...(platform ? { platform } : {}),
      });
      if (result.recorded) {
        this.learningNeedsByRun.set(ctx.traceId, count + 1);
      }
      return {
        ok: true,
        data: {
          recorded: result.recorded,
          deduped: result.deduped === true,
          ...(result.id ? { id: result.id } : {}),
          topic,
          why,
        },
      };
    }
    if (call.verb.name === 'brain.resolve_learning_need') {
      if (!this.learningNeeds) {
        return { ok: false, code: 'learning_unavailable', message: 'Learning needs store not configured' };
      }
      const id = typeof call.args.id === 'string' ? call.args.id.trim() : '';
      const outcome = typeof call.args.outcome === 'string' ? call.args.outcome : '';
      if (!id || (outcome !== 'learned' && outcome !== 'dismissed')) {
        return { ok: false, code: 'invalid_arguments', message: 'id and outcome (learned|dismissed) are required' };
      }
      const note = typeof call.args.note === 'string' ? call.args.note.trim() : undefined;
      const resolved = this.learningNeeds.resolveNeed(id, outcome as 'learned' | 'dismissed', note);
      return { ok: true, data: { resolved, id, outcome, note } };
    }
    if (call.verb.name === 'creative.search_cases') {
      if (!this.memoryKnowledgeReader) {
        return { ok: true, data: { cases: [], note: 'Memory service not configured; no cases available' } };
      }
      const query = typeof call.args.query === 'string' ? call.args.query.trim() : '';
      if (!query || query.length < 2) {
        return { ok: false, code: 'invalid_arguments', message: 'query must be at least 2 characters' };
      }
      const platform = typeof call.args.platform === 'string' ? call.args.platform : undefined;
      try {
        const { searchCreativeCases } = await import('../loop/creative-cases.js');
        const cases = await searchCreativeCases(this.memoryKnowledgeReader, { query, kind: 'creative_case', k: 4, ...(platform ? { platform } : {}) }, ctx.signal);
        return { ok: true, data: { cases, count: cases.length } };
      } catch {
        return { ok: true, data: { cases: [], note: 'Memory service unavailable; no cases retrieved' } };
      }
    }
    if (call.verb.name === 'creative.save_learning') {
      if (!this.memoryKnowledgeWriter) {
        return { ok: true, data: { saved: false, note: 'Memory service not configured; learning not saved' } };
      }
      
      // Learning run enforcement: check budget (fail-closed)
      if (ctx.stepType === 'autonomous_learning') {
        if (!isRecord(ctx.domainState.learningConstraints)) {
          throw new ToolRefusedError('Learning constraints missing; refusing creative.save_learning in learning run (fail-closed)');
        }
        const constraints = ctx.domainState.learningConstraints as unknown as LearningRunConstraints;
        enforceLearningBudget('creative.save_learning', constraints);
        ctx.domainState.learningConstraints = updateLearningBudget(constraints, 'creative.save_learning');
      }
      
      const count = this.creativeLearningsByRun.get(ctx.traceId) ?? 0;
      if (count >= 3) {
        return { ok: false, code: 'rate_limit', message: 'creative.save_learning is limited to 3 saves per run' };
      }
      
      const title = typeof call.args.title === 'string' ? call.args.title.trim() : '';
      const strong = typeof call.args.strong_example === 'string' ? call.args.strong_example.trim() : '';
      const why = typeof call.args.why_it_works === 'string' ? call.args.why_it_works.trim() : '';
      const principles = Array.isArray(call.args.principles) ? call.args.principles.filter((p): p is string => typeof p === 'string' && p.trim().length > 0) : [];
      const weak = typeof call.args.weak_example === 'string' && call.args.weak_example.trim() ? call.args.weak_example.trim() : null;
      const outcome = typeof call.args.outcome === 'string' && call.args.outcome.trim() ? call.args.outcome.trim() : undefined;
      const sourceRef = typeof call.args.source_ref === 'string' && call.args.source_ref.trim() ? call.args.source_ref.trim() : null;
      
      const situationRaw = call.args.situation;
      if (!isRecord(situationRaw)) {
        return { ok: false, code: 'invalid_arguments', message: 'situation must be an object' };
      }
      
      const businessType = typeof situationRaw.businessType === 'string' ? situationRaw.businessType.trim() : '';
      const audience = typeof situationRaw.audience === 'string' ? situationRaw.audience.trim() : '';
      const goal = typeof situationRaw.goal === 'string' ? situationRaw.goal.trim() : '';
      const platform = typeof situationRaw.platform === 'string' ? situationRaw.platform.trim() : '';
      const stage = typeof situationRaw.stage === 'string' && situationRaw.stage.trim() ? situationRaw.stage.trim() : null;
      let proofAvailable = 'none';
      if (typeof situationRaw.proofAvailable === 'string') {
        const trimmed = situationRaw.proofAvailable.trim().slice(0, 100);
        proofAvailable = trimmed || 'none';
      } else if (typeof situationRaw.proofAvailable === 'boolean') {
        proofAvailable = situationRaw.proofAvailable ? 'available' : 'none';
      }
      
      if (!title || !businessType || !audience || !goal || !platform || !strong || !why || principles.length === 0) {
        return { ok: false, code: 'invalid_arguments', message: 'All required fields must be non-empty' };
      }
      
      try {
        const { saveCreativeCase } = await import('../loop/creative-cases.js');
        const result = await saveCreativeCase(this.memoryKnowledgeWriter, {
          title,
          situation: { businessType, stage, audience, goal, platform, proofAvailable },
          weakExample: weak,
          strongExample: strong,
          whyItWorks: why,
          principles,
          outcome,
          source: 'research',
          sourceRef,
        }, ctx.signal);
        
        this.creativeLearningsByRun.set(ctx.traceId, count + 1);
        
        return { ok: true, data: { saved: true, id: result ?? undefined, remaining: 2 - count } };
      } catch {
        return { ok: true, data: { saved: false, note: 'Memory service unavailable; learning not saved' } };
      }
    }
    if (call.verb.name === 'creative.draft_post') {
      const verdict = await checkArtifact({
        artifactKind: 'creative_copy',
        ...(typeof ctx.domainState.landingPageUrl === 'string'
          ? { userLandingPageUrl: ctx.domainState.landingPageUrl }
          : {}),
        payload: call.args,
      });
      if (!verdict.approved) {
        return { ok: false, code: 'guardrail_rejected', message: verdict.reason };
      }
      ctx.domainState.creative_draft = call.args;
      if (isRecord(call.args.plan)) {
        ctx.domainState.approvedPlan = call.args.plan;
        this.writePlatformMinimumsBestEffort(
          extractKnowledgeFromPlanMinimums(call.args.plan, ctx),
          ctx.signal
        );
      }
      // Hub writes goals.approved_creative when the operator approves (or edits) the draft card; the
      // gateway stores nothing. The saved copy reaches later calls as userSuppliedInput.creative.
      return {
        ok: true,
        data: {
          status: 'approved',
          savedBy: 'hub',
          note: 'The operator approved this draft (possibly with edits). Hub saved it as the goal creative; ads.create_campaign now uses the saved copy, not these arguments.',
        },
      };
    }
    if (call.verb.name === 'research.gather') {
      if (!this.research) {
        return {
          ok: false,
          code: 'research_unconfigured',
          message: 'Research provider is not configured; citations were not invented',
        };
      }
      const url = normalizeLandingPageUrl(call.args.url);
      if (!url) {
        return { ok: false, code: 'user_input', message: 'research.gather requires the user-supplied landing page URL' };
      }
      const lookupUrls = Array.isArray(call.args.lookupUrls)
        ? call.args.lookupUrls.filter((u): u is string => typeof u === 'string')
        : undefined;
      const res = await executeGather(this.research, call, ctx, url, lookupUrls);
      if (res.ok) {
        this.gatheredUrlByRun.set(ctx.traceId, url);
        if (isRecord(res.data) && isRecord(res.data.artifact) && Array.isArray(res.data.artifact.sources)) {
          return {
            ...res,
            data: {
              ...res.data,
              artifact: {
                ...res.data.artifact,
                sources: res.data.artifact.sources.map((s) => {
                  if (!isRecord(s)) return s;
                  const copy = { ...s };
                  delete copy.excerpt;
                  return copy;
                }),
              },
            },
          };
        }
      }
      return res;
    }
    if (call.verb.name === 'web.read') {
      const url = typeof call.args.url === 'string' ? call.args.url : '';
      
      // Learning run enforcement: check source allowlist and budget (fail-closed)
      if (ctx.stepType === 'autonomous_learning') {
        if (!isRecord(ctx.domainState.learningConstraints)) {
          throw new ToolRefusedError('Learning constraints missing; refusing web.read in learning run (fail-closed)');
        }
        const constraints = ctx.domainState.learningConstraints as unknown as LearningRunConstraints;
        enforceLearningSource(url, constraints);
        enforceLearningBudget('web.read', constraints);
        ctx.domainState.learningConstraints = updateLearningBudget(constraints, 'web.read');
      }
      
      const find = typeof call.args.find === 'string' ? call.args.find : undefined;
      const cacheKey = `${url}|${find ?? ''}`;
      const seenReads = (isRecord(ctx.domainState.webReadCache) ? ctx.domainState.webReadCache : {}) as Record<string, boolean>;
      if (seenReads[cacheKey]) {
        return { ok: true, data: { url, cached: true, note: 'Already read earlier in this run; use prior excerpts or proceed.' } };
      }
      if (Object.keys(seenReads).length >= 3) {
        return { ok: false, code: 'web_lookup_budget_reached', message: 'Per-run web.read limit (3) reached; proceed with verified data. For connected platforms whose ads.platform_minimums returned not_exposed_by_platform_api or provider_error, use source: provisional_try_on_launch to keep them in the plan and verify minimums at launch.' };
      }
      const { result, page } = await executeWebRead(url, find);
      seenReads[cacheKey] = true;
      ctx.domainState.webReadCache = seenReads;
      if (page) {
        const pages = (isRecord(ctx.domainState.readPages) ? ctx.domainState.readPages : {}) as Record<string, ReadPage>;
        pages[page.url] = page;
        const keys = Object.keys(pages);
        for (const k of keys.slice(0, Math.max(0, keys.length - 8))) delete pages[k];
        ctx.domainState.readPages = pages;
      }
      return result;
    }
    if (call.verb.name === 'fx.rate') {
      const { result, fx } = await executeFxRate(String(call.args.from ?? ''), String(call.args.to ?? ''));
      if (fx) {
        const known = (isRecord(ctx.domainState.fxRates) ? ctx.domainState.fxRates : {}) as Record<string, unknown>;
        ctx.domainState.fxRates = { ...known, [`${fx.from}>${fx.to}`]: fx };
      }
      return result;
    }
    if (call.verb.name === 'ads.platform_minimums') {
      const platform = call.args.platform === 'reddit' ? 'reddit' : 'meta';
      const known = (isRecord(ctx.domainState.platformMinimums) ? ctx.domainState.platformMinimums : {}) as Record<string, unknown>;
      if (known[platform] !== undefined) {
        return { ok: true, data: known[platform] };
      }
      
      // Load cached platform knowledge from memory API if available (server filters by TTL)
      if (this.memoryKnowledgeReader) {
        try {
          const cached = await this.memoryKnowledgeReader.readPlatformMinimums(ctx.workspaceId, [platform], ctx.signal);
          const existing = (isRecord(ctx.domainState.cachedPlatformKnowledge) 
            ? ctx.domainState.cachedPlatformKnowledge 
            : {}) as Record<string, { minDailyBudget: number; currency: string }>;
          
          // Merge per platform instead of caching only once
          for (const entry of cached) {
            existing[entry.platform] = { 
              minDailyBudget: entry.minDailyBudget, 
              currency: entry.currency 
            };
          }
          
          if (Object.keys(existing).length > 0) {
            ctx.domainState.cachedPlatformKnowledge = existing;
          }
        } catch {
          // Best-effort: continue without cached knowledge if memory API fails
        }
      }
      
      const out = this.ads.platformMinimums
        ? await this.ads.platformMinimums({ workspaceId: ctx.workspaceId, userId: ctx.userId, ...(ctx.goalId ? { goalId: ctx.goalId } : {}), traceId: ctx.traceId, platform, signal: ctx.signal })
        : ({ ok: false, platform, code: 'ads_unsupported', message: 'The Ads domain cannot report platform minimums' } as const);
      // Remember what the platform answered (including "none exposed") so a plan can only cite what really came back.
      ctx.domainState.platformMinimums = { ...known, [platform]: out };
      if (out.ok) {
        this.writePlatformMinimumsBestEffort(
          extractKnowledgeFromPlatformMinimums(out, platform, ctx.workspaceId),
          ctx.signal
        );
        return { ok: true, data: out };
      }
      const cachedKnowledge = isRecord(ctx.domainState.cachedPlatformKnowledge)
        ? (ctx.domainState.cachedPlatformKnowledge as Record<string, unknown>)[platform]
        : undefined;
      return {
        ok: true,
        data:
          cachedKnowledge !== undefined
            ? { ...out, cachedMinimum: cachedKnowledge }
            : {
                ...out,
                nextStep:
                  'Use source: provisional_try_on_launch in plan.minimums for this platform and proceed without web.search/web.read.',
              },
      };
    }
    if (call.verb.name === 'web.search') {
      const query = typeof call.args.query === 'string' ? call.args.query : '';
      const maxResults = typeof call.args.maxResults === 'number' ? call.args.maxResults : 5;
      const pmEntries = isRecord(ctx.domainState.platformMinimums)
        ? Object.values(ctx.domainState.platformMinimums).filter(isRecord)
        : [];
      const allMinimumsHandled =
        pmEntries.length > 0 &&
        pmEntries.every(
          (e) => e.ok === true || e.code === 'not_exposed_by_platform_api' || e.code === 'provider_error'
        );
      if (
        allMinimumsHandled &&
        (/\b(minimum|min)\b.*\b(budget|spend|daily)\b/i.test(query) ||
          /\b(budget|spend|daily)\b.*\b(minimum|min)\b/i.test(query))
      ) {
        return {
          ok: false,
          code: 'minimum_lookup_unnecessary',
          message:
            'Do not use web.search for ad platform minimums. Use cachedMinimum if provided, otherwise set source: provisional_try_on_launch in plan.minimums and proceed.',
        };
      }
      ctx.domainState.webSearched = true;
      const searchKey = `${query.trim().toLowerCase()}|${maxResults}`;
      const seenSearches = (isRecord(ctx.domainState.webSearchCache) ? ctx.domainState.webSearchCache : {}) as Record<string, boolean>;
      if (seenSearches[searchKey]) {
        return { ok: true, data: { query, cached: true, note: 'Already searched this exact query in this run; try a different query or proceed.' } };
      }
      if (Object.keys(seenSearches).length >= 3) {
        return { ok: false, code: 'web_lookup_budget_reached', message: 'Per-run web.search limit (3) reached; proceed with verified data. For connected platforms whose ads.platform_minimums returned not_exposed_by_platform_api or provider_error, use source: provisional_try_on_launch to keep them in the plan and verify minimums at launch.' };
      }
      seenSearches[searchKey] = true;
      ctx.domainState.webSearchCache = seenSearches;
      return executeWebSearch(query, maxResults);
    }
    if (call.verb.name === 'geo.brand_audit') {
      const geoUrl = (process.env.GEO_SERVICE_URL ?? '').trim().replace(/\/+$/, '');
      if (!geoUrl) {
        return {
          ok: false,
          code: 'geo_unconfigured',
          message: 'GEO service is not configured (GEO_SERVICE_URL missing)',
        };
      }
      const brandName = typeof call.args.brandName === 'string' ? call.args.brandName.trim() : '';
      const domain = typeof call.args.domain === 'string' ? call.args.domain.trim() : '';
      const prompts = Array.isArray(call.args.prompts)
        ? call.args.prompts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        : [];
      const competitors = Array.isArray(call.args.competitors)
        ? call.args.competitors.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        : [];
      const engines = Array.isArray(call.args.engines)
        ? call.args.engines.filter((e): e is string => typeof e === 'string')
        : undefined;
      try {
        const res = await fetch(`${geoUrl}/v1/geo/audit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspaceId: ctx.workspaceId,
            goalId: ctx.goalId,
            brandName,
            domain,
            competitors,
            prompts,
            ...(engines && engines.length > 0 ? { engines } : {}),
          }),
          signal: AbortSignal.timeout(45_000),
        });
        if (!res.ok) {
          const text = await res.text();
          return { ok: false, code: 'geo_failed', message: `geo-domain returned HTTP ${res.status}: ${text.slice(0, 200)}` };
        }
        const data = (await res.json()) as Record<string, unknown>;
        return { ok: true, data };
      } catch (err) {
        return { ok: false, code: 'geo_failed', message: `geo-domain request failed: ${(err as Error).message}` };
      }
    }
    if (call.verb.name === 'creative.list_assets') {
      const listCallCount = typeof ctx.domainState.listAssetsCallCount === 'number' ? ctx.domainState.listAssetsCallCount : 0;
      if (listCallCount >= 2) {
        return {
          ok: false,
          code: 'asset_lookup_budget_reached',
          message:
            'Per-run creative.list_assets limit (2) reached. Pick from the assets or pageImages already returned above, or call creative.generate_media if a new asset is needed.',
        };
      }
      const listKey = [
        typeof call.args.kind === 'string' ? call.args.kind : '',
        typeof call.args.query === 'string' ? call.args.query : '',
        typeof call.args.tag === 'string' ? call.args.tag : '',
        typeof call.args.useCase === 'string' ? call.args.useCase : '',
      ].join('|');
      const seenLists = (ctx.domainState.listedAssetKeys as string[] | undefined) ?? [];
      if (ctx.domainState.assetsReviewed === true && seenLists.includes(listKey)) {
        return {
          ok: true,
          data: {
            alreadyListed: true,
            note: 'Assets for this query were already listed earlier in this run; reuse assetId/url from that result.',
          },
        };
      }
      const listed = await listHubAssets({
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        ...(typeof call.args.kind === 'string' ? { kind: call.args.kind as MediaKind } : {}),
        ...(typeof call.args.query === 'string' ? { query: call.args.query } : {}),
        ...(typeof call.args.tag === 'string' ? { tag: call.args.tag } : {}),
        ...(typeof call.args.useCase === 'string' ? { useCase: call.args.useCase } : {}),
        ...(typeof call.args.limit === 'number' ? { limit: Math.min(call.args.limit, 8) } : { limit: 8 }),
      });
      if (!listed.ok) {
        return { ok: false, code: listed.code, message: listed.message };
      }
      // Reuse-first: the brain sees past library assets AND the page's own validated images, with what each shows,
      // and judges relevance itself. Code only records what was offered so the decision can be checked and critiqued.
      const pageImages = await this.acceptedPageImages(ctx);
      const notes = mediaNotesOf(ctx);
      const assets = listed.assets.slice(0, 8).map((a) => {
        notes[a.url] = { origin: 'library', assetId: a.id, description: [a.title, a.description, a.prompt].filter(Boolean).join(' | ').slice(0, 600) };
        const summary = [a.description, a.prompt].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 140);
        return {
          assetId: a.id,
          url: a.url,
          kind: a.kind,
          aspectRatio: a.aspectRatio,
          title: a.title,
          ...(summary ? { summary } : {}),
        };
      });
      for (const img of pageImages) notes[img.url] = { origin: 'page', description: img.alt ?? `page ${img.kind}` };
      ctx.domainState.assetsReviewed = true;
      ctx.domainState.listAssetsCallCount = listCallCount + 1;
      ctx.domainState.listedAssetKeys = [...seenLists, listKey];
      return { ok: true, data: { assets, count: assets.length, pageImages } };
    }
    if (call.verb.name === 'creative.generate_media') {
      const kind = (call.args.kind === 'video' ? 'video' : 'image') as MediaKind;
      if (ctx.domainState.assetsReviewed !== true) {
        return {
          ok: false,
          code: 'assets_not_reviewed',
          message:
            'Call creative.list_assets first: it returns past library assets and the page\'s own images. Reuse one if it fits the hook and is good enough; generate only when none does.',
        };
      }
      const prompt = typeof call.args.prompt === 'string' ? call.args.prompt.trim() : '';
      const aspectRatio = typeof call.args.aspectRatio === 'string' ? (call.args.aspectRatio as MediaAspectRatio) : undefined;
      // Dedupe check against existing workspace assets before billing fal.ai
      const existing = await listHubAssets({
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        kind,
        limit: 50,
      });
      if (existing.ok) {
        const match = existing.assets.find(
          (a) =>
            (a.prompt ?? '').trim().toLowerCase() === prompt.toLowerCase() &&
            (!aspectRatio || a.aspectRatio === aspectRatio)
        );
        if (match) {
          return { ok: true, data: { ...match, assetId: match.id, reusedExisting: true } };
        }
      }

      const source = typeof call.args.source === 'string' ? (call.args.source as MediaSource) : 'auto';
      const runKey = ctx.traceId;
      const aiCount = this.aiMediaByRun.get(runKey) ?? 0;
      if ((source === 'ai' || source === 'auto') && aiCount >= MAX_AI_MEDIA_PER_RUN) {
        return {
          ok: false,
          code: 'ai_media_cap',
          message: `Per-run AI generation cap reached (${MAX_AI_MEDIA_PER_RUN} fal.ai assets: one image and at most two regenerations). Use the best image you already have, or none.`,
        };
      }
      let researchAccepted = true;
      if ((source === 'ai' || source === 'auto') && this.research?.store) {
        const pageUrl =
          typeof ctx.domainState.landingPageUrl === 'string'
            ? ctx.domainState.landingPageUrl
            : typeof ctx.domainState.url === 'string'
              ? ctx.domainState.url
              : this.gatheredUrlByRun.get(runKey);
        const artifact = pageUrl
          ? await lookupCurrentArtifact(this.research.store, bindingFromCtx(ctx), pageUrl)
          : undefined;
        if (!artifact || (artifact.status !== 'accepted' && artifact.status !== 'awaiting_acceptance')) {
          researchAccepted = false;
        }
      }

      const effectiveSource: MediaSource = !researchAccepted ? 'stock' : source;
      const estimatedCostUsd = kind === 'video' ? 0.25 : 0.04;
      const goalKey = ctx.goalId ?? ctx.traceId;
      if (effectiveSource !== 'stock') {
        if (ctx.goalId && !this.goalCostLedger.isHydrated(goalKey)) {
          const persisted = await fetchHubGoalCostTotal(ctx.goalId);
          if (persisted !== null) {
            this.goalCostLedger.hydrate(goalKey, persisted);
          }
        }
        const capCheck = this.goalCostLedger.canSpend(goalKey, estimatedCostUsd);
        if (!capCheck.allowed) {
          return { ok: false, code: capCheck.code, message: capCheck.reason };
        }
        // The brain states why nothing existing fits; code never fills in a justification on its behalf.
        const justification = call.args.justification as PaidActionJustification | undefined;
        const evidence = typeof call.args.evidence === 'string' ? call.args.evidence.trim() : '';
        if (!justification || evidence.length < 20) {
          return {
            ok: false,
            code: 'spend_gate_denied',
            message:
              'Paid generation needs justification (no_usable_site_image | format_mismatch | existing_asset_rejected_quality | user_requested, the last only when the operator asked) and evidence naming the library assets and page images you reviewed and why none fits the hook.',
          };
        }
        const pageImageCount = kind === 'image' ? (await this.acceptedPageImages(ctx)).length : 0;
        const gate = evaluateSpendGate({
          goalId: goalKey,
          actionType: 'media_generate',
          estimatedCostUsd,
          justification,
          evidence,
          hasUsableExistingImage: (existing.ok && existing.assets.some((a) => a.kind === 'image')) || pageImageCount > 0,
        });
        if (!gate.allowed) {
          return { ok: false, code: gate.code, message: gate.reason };
        }
      }
      let outcome = await generateCreativeMedia({
        kind,
        prompt,
        ...(typeof call.args.searchQuery === 'string' ? { searchQuery: call.args.searchQuery } : {}),
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(typeof call.args.quality === 'string' ? { quality: call.args.quality as MediaQuality } : {}),
        source: effectiveSource,
        ...(typeof call.args.sourceImageUrl === 'string' ? { sourceImageUrl: call.args.sourceImageUrl } : {}),
        ...(call.args.durationSeconds === 5 || call.args.durationSeconds === 10
          ? { durationSeconds: call.args.durationSeconds }
          : {}),
      });
      // An image the brain asked to be GENERATED from its own brief is never swapped for unrelated stock; stock is only
      // a fallback for stock requests (or when research is not accepted yet).
      if (!outcome.ok && (outcome.code === 'media_unconfigured' || outcome.code === 'media_failed') && kind === 'image' && !(source === 'ai' && researchAccepted)) {
        console.warn('[creative.generate_media] falling back to Wikimedia stock:', {
          requestedSource: source,
          effectiveSource,
          researchAccepted,
          code: outcome.code,
          message: outcome.message,
        });
        const query = typeof call.args.searchQuery === 'string' && call.args.searchQuery.trim()
          ? call.args.searchQuery.trim()
          : prompt;
        outcome = await fetchWikimediaStock(query, aspectRatio ?? '4:5');
      }
      if (!outcome.ok && !researchAccepted) {
        return {
          ok: false,
          code: 'research_not_accepted',
          message:
            'Research artifact is not accepted yet and no free stock image matched. Do NOT retry creative.generate_media in this turn; proceed with creative.draft_post (text-first) or wait for research acceptance.',
        };
      }
      if (!outcome.ok) {
        return {
          ok: false,
          code: outcome.code,
          message:
            source === 'ai' && outcome.code === 'media_unconfigured'
              ? `${outcome.message} No image was made: draft without one and say in the rationale that the operator needs to add an image before Meta Feed launch. Do not retry.`
              : outcome.message,
        };
      }
      if (outcome.asset.provider === 'fal') {
        this.aiMediaByRun.set(runKey, aiCount + 1);
        this.goalCostLedger.recordSpend(goalKey, estimatedCostUsd);
        if (ctx.goalId) {
          void recordHubPaidAction({
            workspaceId: ctx.workspaceId,
            goalId: ctx.goalId,
            userId: ctx.userId,
            actionType: 'media_generate',
            estimatedCostUsd,
            justification: (call.args.justification as PaidActionJustification | undefined) ?? 'existing_asset_rejected_quality',
            evidence:
              typeof call.args.evidence === 'string' && call.args.evidence.trim().length > 0
                ? `${call.args.evidence.trim()} [provider=fal; model=${outcome.asset.model}]`
                : `provider=fal; model=${outcome.asset.model}; kind=${kind}`,
          });
        }
      }
      const strArr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
      const saved = await saveHubAsset({
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        ...(ctx.goalId ? { goalId: ctx.goalId } : {}),
        asset: outcome.asset,
        ...(typeof call.args.title === 'string' ? { title: call.args.title } : {}),
        ...(typeof call.args.description === 'string' ? { description: call.args.description } : {}),
        tags: strArr(call.args.tags),
        ...(typeof call.args.visualStyle === 'string' ? { visualStyle: call.args.visualStyle } : {}),
        brandElements: strArr(call.args.brandElements),
        useCases: strArr(call.args.useCases),
        ...(typeof call.args.parentAssetId === 'string' ? { parentAssetId: call.args.parentAssetId } : {}),
      });
      mediaNotesOf(ctx)[outcome.asset.url] = {
        origin: outcome.asset.provider === 'fal' ? 'generated' : 'stock',
        ...(saved ? { assetId: saved.id } : {}),
        description: [call.args.title, call.args.description, prompt].filter((x) => typeof x === 'string' && x).join(' | ').slice(0, 600),
      };
      return {
        ok: true,
        data: {
          ...(outcome.asset as unknown as Record<string, unknown>),
          ...(saved ? { assetId: saved.id, persistedToAssetService: true } : { persistedToAssetService: false }),
        },
      };
    }
    if (call.verb.name === 'ads.plan') {
      const effectiveCaps = mergeSpendCaps(this.spendCaps, ctx.goalSpendCaps);
      const planned = evaluateCampaignPlan(call.args, undefined, effectiveCaps);
      if (!planned.ok) {
        return { ok: false, code: planned.code, message: planned.message };
      }
      ctx.domainState.lastPlannerResult = planned.plan;
      return { ok: true, data: planned.plan };
    }
    if (call.verb.limb === 'ads') {
      if (typeof call.args.providerCampaignId === 'string' || typeof call.args.providerAdId === 'string') {
        return {
          ok: false,
          code: 'provider_id_refused',
          message: 'pass probaCampaignId only; provider resource ids are mapped by the Ads domain',
        };
      }
      let args = call.args;
      if (call.verb.name === 'ads.create_campaign') {
        const approved = isRecord(ctx.domainState.approvedPlan) ? ctx.domainState.approvedPlan : undefined;
        const oneClick = isRecord(ctx.domainState.oneClick) ? ctx.domainState.oneClick : undefined;
        const lastPlan = ctx.domainState.lastPlannerResult as PlannerBoundsPlan | undefined;
        // Operator-approved plan/oneClick bounds supersede an earlier pre-minimums ads.plan estimate.
        const effectivePlan: PlannerBoundsPlan | undefined =
          approved || oneClick
            ? (() => {
                const src = approved ?? oneClick!;
                const rawCells = Array.isArray(src.cells) ? (src.cells as Array<Record<string, unknown>>) : [];
                const cellDailySum = rawCells.reduce(
                  (sum, c) =>
                    sum + (typeof c.dailyBudget === 'number' && Number.isFinite(c.dailyBudget) ? c.dailyBudget : 0),
                  0
                );
                const approvedDaily =
                  cellDailySum > 0
                    ? Number(cellDailySum.toFixed(2))
                    : typeof src.dailyBudget === 'number' && Number.isFinite(src.dailyBudget)
                      ? src.dailyBudget
                      : lastPlan?.dailyBudget;
                const platforms =
                  rawCells.length > 0
                    ? rawCells.map((c) => c.platform).filter((p): p is string => typeof p === 'string')
                    : typeof src.platform === 'string'
                      ? [src.platform]
                      : lastPlan?.platforms ?? [];
                if (approvedDaily === undefined || platforms.length === 0) return lastPlan;
                return {
                  ...(lastPlan ?? {}),
                  dailyBudget: approvedDaily,
                  totalBudget:
                    typeof src.lifetimeBudget === 'number' ? src.lifetimeBudget : lastPlan?.totalBudget ?? approvedDaily,
                  platforms,
                  objective:
                    typeof src.objective === 'string'
                      ? src.objective
                      : lastPlan?.objective ??
                        (typeof call.args.objective === 'string' ? call.args.objective : 'OUTCOME_TRAFFIC'),
                } as PlannerBoundsPlan;
              })()
            : lastPlan;
        if (effectivePlan) {
          const prevCreated = Array.isArray(ctx.domainState.createdCampaigns)
            ? (ctx.domainState.createdCampaigns as Array<{ dailyBudget?: unknown }>)
            : [];
          const priorDailySum = prevCreated.reduce(
            (sum, item) => sum + (typeof item.dailyBudget === 'number' ? item.dailyBudget : 0),
            0
          );
          const boundsCheck = validateAgainstPlannerBounds(call.args, effectivePlan, priorDailySum);
          if (!boundsCheck.ok) {
            return boundsCheck;
          }
        }
        if (call.args.creative && typeof call.args.creative === 'object' && !Array.isArray(call.args.creative)) {
          const verdict = await checkArtifact({
            artifactKind: 'creative_copy',
            ...(typeof ctx.domainState.landingPageUrl === 'string'
              ? { userLandingPageUrl: ctx.domainState.landingPageUrl }
              : {}),
            ...(lastPlan
              ? {
                  plannerBounds: {
                    dailyBudget: lastPlan.dailyBudget,
                    totalBudget: lastPlan.totalBudget,
                    platforms: lastPlan.platforms,
                    countries: lastPlan.countries,
                  },
                }
              : {}),
            payload: call.args.creative as Record<string, unknown>,
          });
          if (!verdict.approved) {
            return { ok: false, code: 'guardrail_rejected', message: verdict.reason };
          }
        }
        const accepted = await this.acceptedResearch(call, ctx);
        if (!accepted.ok) return accepted;
        const defaults = resolveCreateDefaults(call.args, ctx.domainState);
        // Forward the Hub-accepted research binding plus a gateway attestation so
        // Ads can verify (it never calls Hub). Not part of the approval hash.
        args = {
          ...call.args,
          ...defaults,
          researchAcceptance: {
            artifactId: accepted.artifact.artifactId,
            version: accepted.artifact.version,
            inputRevision: accepted.artifact.inputRevision,
          },
          researchAttestation: {
            status: 'accepted',
            landingPageUrl: accepted.artifact.landingPageUrl,
            acceptedAt: accepted.artifact.acceptedAt,
            sourceCount: accepted.artifact.sources.length,
            findingCount: accepted.artifact.findings.length,
          },
        };
      }
      const effectiveCaps = mergeSpendCaps(this.spendCaps, ctx.goalSpendCaps);
      const result = await this.ads.execute({
        traceId: ctx.traceId,
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        goalId: ctx.goalId,
        verb: call.verb.name,
        args,
        idempotencyKey: call.idempotencyKey,
        ...(effectiveCaps.lifetimeCap ? { goalLifetimeCap: effectiveCaps.lifetimeCap } : {}),
        ...(effectiveCaps.dailyCap ? { goalDailyCap: effectiveCaps.dailyCap } : {}),
        signal: ctx.signal,
      });
      
      // Persist learned constraints from platform_error to memory platform_knowledge
      if (result.learnedConstraints && result.learnedConstraints.length > 0) {
        const entries: PlatformMinimumKnowledgeEntry[] = result.learnedConstraints.map((lc) => ({
          platform: lc.platform,
          currency: lc.currency,
          minDailyBudget: lc.value,
          // memory-api requires objective + asOf; use the refused field name and observation time.
          objective: lc.field,
          source: 'platform_error' as const,
          asOf: lc.observedAt,
          observedAt: lc.observedAt,
          ttlSeconds: 604_800, // 7 days for platform_error constraints
          workspaceId: ctx.workspaceId,
        }));
        this.writePlatformMinimumsBestEffort(entries, ctx.signal);
      }
      
      if (result.ok) {
        const campaigns = Array.isArray(ctx.domainState.probaCampaigns)
          ? (ctx.domainState.probaCampaigns as string[])
          : [];
        if (!campaigns.includes(result.data.probaCampaignId)) campaigns.push(result.data.probaCampaignId);
        ctx.domainState.probaCampaigns = campaigns;
        if (result.data.mappings) ctx.domainState.providerMappings = result.data.mappings;
        if (call.verb.name === 'ads.create_campaign') {
          const firstMapping = result.data.mappings?.[0];
          const entry = {
            verb: 'ads.create_campaign',
            ok: true,
            probaCampaignId: result.data.probaCampaignId,
            ...(typeof call.args.name === 'string' ? { name: call.args.name } : {}),
            platform: typeof call.args.platform === 'string' ? call.args.platform : (firstMapping?.provider ?? 'reddit'),
            ...(typeof call.args.dailyBudget === 'number' ? { dailyBudget: call.args.dailyBudget } : {}),
            ...(typeof call.args.currency === 'string' ? { currency: call.args.currency } : {}),
            ...(firstMapping?.providerCampaignId ? { providerCampaignId: firstMapping.providerCampaignId } : {}),
            ...(firstMapping?.providerAdGroupId ? { providerAdGroupId: firstMapping.providerAdGroupId } : {}),
            ...(firstMapping?.providerAdId ? { providerAdId: firstMapping.providerAdId } : {}),
            ...(typeof result.data.deliverableAd === 'boolean' ? { deliverableAd: result.data.deliverableAd } : {}),
            ...(result.data.providerLaunch ? { providerLaunch: result.data.providerLaunch } : {}),
            // Creates are always PAUSED on the provider (G1); say so even if an older Ads omits it.
            providerStatus: typeof result.data.providerStatus === 'string' ? result.data.providerStatus : 'PAUSED',
          };
          const createdList = Array.isArray(ctx.domainState.createdCampaigns)
            ? (ctx.domainState.createdCampaigns as Array<Record<string, unknown>>)
            : [];
          if (!createdList.some((c) => c.probaCampaignId === entry.probaCampaignId)) {
            createdList.push(entry);
          }
          ctx.domainState.createdCampaigns = createdList;
          ctx.domainState.createdCampaign = entry;
        }
        return { ok: true, data: result.data, ...(result.learnedConstraints ? { learnedConstraints: result.learnedConstraints } : {}) };
      }
      return { 
        ok: false, 
        code: result.code, 
        message: result.message,
        ...(result.details ? { details: result.details } : {}),
        ...(result.learnedConstraints ? { learnedConstraints: result.learnedConstraints } : {})
      };
    }
    throw new ToolRefusedError(`no domain adapter for ${call.verb.name}`);
  }

  private async acceptedResearch(
    call: LimbCall,
    ctx: LimbExecutionContext
  ): Promise<{ ok: true; artifact: ResearchArtifact } | { ok: false; code: string; message: string }> {
    if (!this.research) {
      return {
        ok: false,
        code: 'research_unconfigured',
        message: 'ads.create_campaign requires an accepted source-backed research artifact; research runtime is missing',
      };
    }
    const landingPageUrl = normalizeLandingPageUrl(call.args.landingPageUrl);
    const artifact = await lookupCurrentArtifact(this.research.store, bindingFromCtx(ctx), landingPageUrl);
    const need = researchAcceptedNeed(artifact, landingPageUrl);
    if (need || !artifact || artifact.status !== 'accepted' || !artifact.acceptedAt) {
      return { ok: false, code: 'research_not_accepted', message: need?.message ?? 'research artifact is not accepted' };
    }
    return { ok: true, artifact };
  }
}

/** At most one generated image plus two regenerations per run (about $0.04 each). */
export const MAX_AI_MEDIA_PER_RUN = 3;

export interface MediaNote {
  origin: 'library' | 'page' | 'generated' | 'stock';
  assetId?: string;
  /** What the image shows, from the library record, the page alt text, or the generation prompt; read by the critique pass. */
  description: string;
}

/** url -> what the run knows about that image (for the image decision record and the critique pass). */
export function mediaNotesOf(ctx: { domainState: Record<string, unknown> }): Record<string, MediaNote> {
  const existing = ctx.domainState.mediaNotes;
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) return existing as Record<string, MediaNote>;
  const fresh: Record<string, MediaNote> = {};
  ctx.domainState.mediaNotes = fresh;
  return fresh;
}
