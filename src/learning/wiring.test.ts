import { describe, expect, it, vi } from 'vitest';
import { LearningScheduler } from './scheduler.js';
import { DomainLimbExecutor } from '../limbs/dispatcher.js';
import { verbByName } from '../limbs/catalog.js';
import { SystemClock } from '../adapters/system-clock.js';
import { createLogger } from '../logger.js';
import { formatLearningBrief } from '../loop/learning-flow.js';
import { RunUsageLedger } from '../usage/reservations.js';
import { BudgetExhaustedError } from '../errors.js';
const schedulerConfig = {
  enabled: true,
  checkIntervalMs: 60_000,
  scheduleMs: 86_400_000,
  maxRunsPerDay: 4,
  maxDailyCostUsd: 5.0,
  maxWebReads: 6,
  maxSaves: 5,
  maxCostUsd: 2.0,
  allowedSources: ['https://www.facebook.com/business/'],
  examplesFile: 'config/learning-examples.json',
  runStoreDir: '',
};

function ctx(traceId = 'trace-1') {
  return {
    workspaceId: 'ws',
    userId: 'user',
    traceId,
    signal: new AbortController().signal,
    approval: { status: 'granted' as const, resume: { askId: 'a1', choice: 'approve' as const } },
    domainState: {},
  };
}

describe('learning wiring invariants', () => {
  it('brain.flag_learning_need records via injected scheduler (not a no-op success)', async () => {
    const onRun = vi.fn().mockResolvedValue('run-1');
    const scheduler = new LearningScheduler(schedulerConfig, new SystemClock(), createLogger('silent'), onRun);
    const executor = new DomainLimbExecutor({ execute: vi.fn() } as never, undefined, {}, undefined, undefined, scheduler);
    const verb = verbByName('brain.flag_learning_need')!;

    const res = await executor.execute(
      { callId: 'c1', verb, args: { topic: 'Reddit B2B cold audience', why: 'No matching cases' }, idempotencyKey: 'k1' },
      ctx()
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toMatchObject({ recorded: true, topic: 'Reddit B2B cold audience' });
    expect(scheduler.getNeeds()).toHaveLength(1);
    expect(scheduler.getNeeds()[0]?.topic).toBe('Reddit B2B cold audience');
    expect(scheduler.getNeeds()[0]?.source).toBe('brain');
  });

  it('brain.resolve_learning_need resolves via injected scheduler', async () => {
    const scheduler = new LearningScheduler(schedulerConfig, new SystemClock(), createLogger('silent'), vi.fn().mockResolvedValue('run-1'));
    const recorded = scheduler.recordNeed({ topic: 'Meta Reels CPA', why: 'gap', source: 'brain' });
    expect(recorded.recorded).toBe(true);
    const executor = new DomainLimbExecutor({ execute: vi.fn() } as never, undefined, {}, undefined, undefined, scheduler);
    const verb = verbByName('brain.resolve_learning_need')!;

    const res = await executor.execute(
      { callId: 'c2', verb, args: { id: recorded.id, outcome: 'learned', note: 'saved case' }, idempotencyKey: 'k2' },
      ctx()
    );

    expect(res.ok).toBe(true);
    const need = scheduler.getNeeds().find((n) => n.id === recorded.id);
    expect(need?.resolvedAt).toBeTruthy();
    expect(need?.outcome).toBe('learned');
  });

  it('flag without injected store fails closed (does not pretend to record)', async () => {
    const executor = new DomainLimbExecutor({ execute: vi.fn() } as never);
    const verb = verbByName('brain.flag_learning_need')!;
    const res = await executor.execute(
      { callId: 'c3', verb, args: { topic: 'x', why: 'y' }, idempotencyKey: 'k3' },
      ctx()
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('learning_unavailable');
  });

  it('flagged need makes next scheduler check start a learning run whose brief lists that need', async () => {
    let capturedNeeds: import('./needs.js').LearningNeed[] = [];
    const onRun = vi.fn().mockImplementation(async (needs: import('./needs.js').LearningNeed[]) => {
      capturedNeeds = needs;
      return 'run-need-1';
    });
    const scheduler = new LearningScheduler(schedulerConfig, new SystemClock(), createLogger('silent'), onRun);

    const flag = scheduler.recordNeed({
      topic: 'Google Ads non-USD minimums',
      why: 'API did not expose minimums',
      source: 'brain',
      platform: 'google',
    });
    expect(flag.recorded).toBe(true);

    await scheduler.checkNow();

    expect(onRun).toHaveBeenCalledTimes(1);
    expect(capturedNeeds).toHaveLength(1);
    expect(capturedNeeds[0]?.topic).toBe('Google Ads non-USD minimums');

    const brief = formatLearningBrief(
      scheduler.getExamples(),
      {
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSourcePrefixes: schedulerConfig.allowedSources,
        webReadsUsed: 0,
        savesUsed: 0,
      },
      capturedNeeds
    );
    expect(brief).toContain('Google Ads non-USD minimums');
    expect(brief).toContain(capturedNeeds[0]!.id);
    expect(brief).toContain('Pending Needs');
  });

  it('learning run maxCostUsd stops further LLM calls at the cap', () => {
    const ledger = new RunUsageLedger({
      maxIterations: 16,
      maxLlmCalls: 12,
      maxToolCalls: 24,
      maxPromptTokens: null,
      maxCompletionTokens: null,
      maxTotalTokens: 8000,
      maxCostUsd: 2.0, // same as learning per-run budget from startLearningRun
      responseTokenReserve: 512,
      contextBudgetTokens: 4000,
    });
    ledger.observePricing({
      kind: 'verified',
      promptUsdPerMillion: 0.15,
      completionUsdPerMillion: 0.6,
      version: 'test-v1',
    });
    expect(() => ledger.assertCanCallLlm()).not.toThrow();
    ledger.recordLlmTurn({
      message: { role: 'assistant', content: 'ok' },
      finishReason: 'stop',
      model: 'test',
      provider: 'test',
      usage: { promptTokens: 100, completionTokens: 50 },
      latencyMs: 1,
      cost: { estimate: 2.0, currency: 'USD', pricingVersion: 'test-v1' },
    });
    expect(() => ledger.assertCanCallLlm()).toThrow(BudgetExhaustedError);
    expect(() => ledger.assertCanCallLlm()).toThrow(/USD ceiling/);
  });
});
