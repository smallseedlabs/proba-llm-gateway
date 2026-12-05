import { describe, expect, it, vi } from 'vitest';
import { HttpMemoryKnowledgeWriter, type MemoryKnowledgeWriter } from '../adapters/memory-knowledge.js';
import { SystemClock } from '../adapters/system-clock.js';
import { MemoryResearchStore } from '../research/memory-store.js';
import { TEST_GOAL_ID, TEST_THREAD_ID, TEST_USER_ID } from '../testing/fixtures.js';
import { SourcedResearchProvider, TEST_LANDING_URL, seedAcceptedResearch } from '../testing/research.js';
import { verbByName } from './catalog.js';
import { DomainLimbExecutor } from './dispatcher.js';

async function acceptedResearchRuntime() {
  const store = new MemoryResearchStore('test');
  await seedAcceptedResearch(store);
  return { provider: new SourcedResearchProvider(), store, clock: new SystemClock() };
}

describe('DomainLimbExecutor goalSpendCaps & create defaults', () => {
  it('forwards request goalSpendCaps (tightened with env defaults) on create_campaign and update_campaign', async () => {
    const adsExecute = vi.fn().mockResolvedValue({ ok: true, data: { probaCampaignId: 'camp-1', mappings: [] } });
    const executor = new DomainLimbExecutor(
      { execute: adsExecute } as never,
      await acceptedResearchRuntime(),
      { lifetimeCap: 200, dailyCap: 50 }
    );
    const createVerb = verbByName('ads.create_campaign')!;
    const updateVerb = verbByName('ads.update_campaign')!;

    const createRes = await executor.execute(
      {
        callId: 'c1',
        verb: createVerb,
        args: { name: 'Test', landingPageUrl: TEST_LANDING_URL, dailyBudget: 5, currency: 'GBP', platform: 'meta' },
        idempotencyKey: 'k1',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-1',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a1', choice: 'approve' } },
        domainState: {},
        goalSpendCaps: { lifetimeCap: 35, dailyCap: 10 },
      }
    );
    expect(createRes.ok).toBe(true);
    expect(adsExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        verb: 'ads.create_campaign',
        goalLifetimeCap: 35,
        goalDailyCap: 10,
      })
    );

    const updateRes = await executor.execute(
      {
        callId: 'c2',
        verb: updateVerb,
        args: { probaCampaignId: 'camp-1', dailyBudget: 4, lifetimeBudget: 28 },
        idempotencyKey: 'k2',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-1',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a2', choice: 'approve' } },
        domainState: {},
        goalSpendCaps: { lifetimeCap: 35, dailyCap: 10 },
      }
    );
    expect(updateRes.ok).toBe(true);
    expect(adsExecute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        verb: 'ads.update_campaign',
        goalLifetimeCap: 35,
        goalDailyCap: 10,
      })
    );
  });

  it('injects lifetimeBudget and schedule.endTime from approvedPlan / oneClick cell when omitted on create_campaign', async () => {
    const adsExecute = vi.fn().mockResolvedValue({ ok: true, data: { probaCampaignId: 'camp-2', mappings: [] } });
    const executor = new DomainLimbExecutor({ execute: adsExecute } as never, await acceptedResearchRuntime());
    const createVerb = verbByName('ads.create_campaign')!;

    const futureStartMs = Date.now() + 86_400_000;
    const futureStartIso = new Date(futureStartMs).toISOString();
    const expectedEndIso = new Date(futureStartMs + 7 * 86_400_000).toISOString();
    const res = await executor.execute(
      {
        callId: 'c3',
        verb: createVerb,
        args: {
          name: 'Meta Cell',
          landingPageUrl: TEST_LANDING_URL,
          dailyBudget: 5,
          currency: 'GBP',
          platform: 'meta',
          schedule: { startTime: futureStartIso },
        },
        idempotencyKey: 'k3',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-1',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a3', choice: 'approve' } },
        domainState: {
          approvedPlan: {
            platform: 'meta',
            durationDays: 7,
            dailyBudget: 5,
            cells: [{ platform: 'meta', dailyBudget: 5 }],
          },
        },
      }
    );
    expect(res.ok).toBe(true);
    expect(adsExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.objectContaining({
          lifetimeBudget: 35,
          schedule: {
            startTime: futureStartIso,
            endTime: expectedEndIso,
          },
        }),
      })
    );
  });

  it('replaces past/stale LLM schedule.startTime and schedule.endTime with future dates from durationDays', async () => {
    const adsExecute = vi.fn().mockResolvedValue({
      ok: true,
      data: { commandId: 'cmd-4', probaCampaignId: 'camp-4', status: 'succeeded' },
    });
    const executor = new DomainLimbExecutor({ execute: adsExecute } as never, await acceptedResearchRuntime());
    const createVerb = verbByName('ads.create_campaign')!;

    const beforeMs = Date.now();
    const res = await executor.execute(
      {
        callId: 'c4',
        verb: createVerb,
        args: {
          name: 'Reddit Cell',
          landingPageUrl: TEST_LANDING_URL,
          dailyBudget: 5,
          currency: 'GBP',
          platform: 'reddit',
          schedule: {
            startTime: '2026-02-12T00:00:00.000Z',
            endTime: '2026-02-14T00:00:00.000Z',
          },
        },
        idempotencyKey: 'k4',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-1',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a1', choice: 'approve' } },
        domainState: { approvedPlan: { platform: 'reddit', dailyBudget: 5, durationDays: 2 } },
      }
    );

    expect(res.ok).toBe(true);
    const passedArgs = adsExecute.mock.calls[0]?.[0]?.args as {
      lifetimeBudget?: number;
      schedule?: { startTime?: string; endTime?: string };
    };
    expect(passedArgs.lifetimeBudget).toBe(10);
    expect(Date.parse(passedArgs.schedule?.startTime ?? '')).toBeGreaterThanOrEqual(beforeMs - 1000);
    expect(Date.parse(passedArgs.schedule?.endTime ?? '')).toBeGreaterThanOrEqual(beforeMs + 2 * 86_400_000 - 1000);
  });
});

describe('DomainLimbExecutor learned constraints', () => {
  it('passes through learnedConstraints and details from successful create_campaign with platform_error', async () => {
    const learnedConstraints = [{
      platform: 'reddit',
      field: 'dailyBudget',
      value: 10,
      currency: 'USD',
      source: 'platform_error' as const,
      observedAt: '2026-12-02T10:00:00Z',
    }];
    const adsExecute = vi.fn().mockResolvedValue({
      ok: true,
      data: { probaCampaignId: 'camp-5', mappings: [] },
      learnedConstraints,
    });
    const writePlatformMinimums = vi.fn().mockResolvedValue(undefined);
    const writeCreativeCase = vi.fn().mockResolvedValue(null);
    const memoryKnowledgeWriter: MemoryKnowledgeWriter = { writePlatformMinimums, writeCreativeCase };
    const executor = new DomainLimbExecutor(
      { execute: adsExecute } as never,
      await acceptedResearchRuntime(),
      {},
      memoryKnowledgeWriter
    );
    const createVerb = verbByName('ads.create_campaign')!;

    const res = await executor.execute(
      {
        callId: 'c5',
        verb: createVerb,
        args: { name: 'Test', landingPageUrl: TEST_LANDING_URL, dailyBudget: 5, currency: 'USD', platform: 'reddit' },
        idempotencyKey: 'k5',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-5',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a5', choice: 'approve' } },
        domainState: {},
      }
    );

    expect(res.ok).toBe(true);
    expect(res.learnedConstraints).toEqual(learnedConstraints);
    expect(writePlatformMinimums).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          platform: 'reddit',
          currency: 'USD',
          minDailyBudget: 10,
          source: 'platform_error',
          observedAt: '2026-12-02T10:00:00Z',
          ttlSeconds: 604_800,
          workspaceId: 'seedbed',
        }),
      ],
      expect.any(AbortSignal)
    );
  });

  it('passes through learnedConstraints and details from failed create_campaign', async () => {
    const learnedConstraints = [{
      platform: 'reddit',
      field: 'dailyBudget',
      value: 100,
      currency: 'USD',
      source: 'platform_error' as const,
      observedAt: '2026-12-02T10:00:00Z',
    }];
    const adsExecute = vi.fn().mockResolvedValue({
      ok: false,
      code: 'provider_refused',
      message: 'goal_value must be at least $100',
      details: { parsedMinimumDaily: 100, currency: 'USD' },
      learnedConstraints,
    });
    const writePlatformMinimums = vi.fn().mockResolvedValue(undefined);
    const writeCreativeCase = vi.fn().mockResolvedValue(null);
    const memoryKnowledgeWriter: MemoryKnowledgeWriter = { writePlatformMinimums, writeCreativeCase };
    const executor = new DomainLimbExecutor(
      { execute: adsExecute } as never,
      await acceptedResearchRuntime(),
      {},
      memoryKnowledgeWriter
    );
    const createVerb = verbByName('ads.create_campaign')!;

    const res = await executor.execute(
      {
        callId: 'c6',
        verb: createVerb,
        args: { name: 'Test', landingPageUrl: TEST_LANDING_URL, dailyBudget: 5, currency: 'USD', platform: 'reddit' },
        idempotencyKey: 'k6',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-6',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a6', choice: 'approve' } },
        domainState: {},
      }
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.details).toEqual({ parsedMinimumDaily: 100, currency: 'USD' });
      expect(res.learnedConstraints).toEqual(learnedConstraints);
    }
    expect(writePlatformMinimums).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          platform: 'reddit',
          currency: 'USD',
          minDailyBudget: 100,
          source: 'platform_error',
          observedAt: '2026-12-02T10:00:00Z',
          ttlSeconds: 604_800,
          workspaceId: 'seedbed',
        }),
      ],
      expect.any(AbortSignal)
    );
  });
});

describe('DomainLimbExecutor platform minimums knowledge write-back', () => {
  it('triggers best-effort write-back on ads.platform_minimums when memoryKnowledgeWriter is provided', async () => {
    const writePlatformMinimums = vi.fn().mockResolvedValue(undefined);
    const writeCreativeCase = vi.fn().mockResolvedValue(null);
    const memoryKnowledgeWriter: MemoryKnowledgeWriter = { writePlatformMinimums, writeCreativeCase };
    const platformMinimums = vi.fn().mockResolvedValue({
      ok: true,
      platform: 'meta',
      currency: 'GBP',
      source: 'platform_api',
      endpoint: 'GET /act_1/minimum_budgets',
      asOf: '2026-11-29T10:00:00Z',
      unit: 'daily',
      fields: {
        min_daily_budget_high_freq: 0.78,
        min_daily_budget_imp: 0.75,
        min_daily_budget_low_freq: 3.72,
      },
    });
    const executor = new DomainLimbExecutor(
      { execute: vi.fn(), platformMinimums } as never,
      await acceptedResearchRuntime(),
      {},
      memoryKnowledgeWriter
    );
    const verb = verbByName('ads.platform_minimums')!;
    const res = await executor.execute(
      { callId: 'pm1', verb, args: { platform: 'meta' }, idempotencyKey: 'k-pm1' },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-pm1',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-pm1', choice: 'approve' } },
        domainState: {},
      }
    );

    expect(res.ok).toBe(true);
    expect(writePlatformMinimums).toHaveBeenCalledTimes(1);
    expect(writePlatformMinimums).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          platform: 'meta',
          currency: 'GBP',
          minDailyBudget: 0.78,
          objective: 'LINK_CLICKS',
          source: 'platform_api',
          sourceRef: 'GET /act_1/minimum_budgets',
          asOf: '2026-11-29T10:00:00Z',
          ttlSeconds: 86_400,
          workspaceId: 'seedbed',
        }),
        expect.objectContaining({
          platform: 'meta',
          currency: 'GBP',
          minDailyBudget: 0.75,
          objective: 'IMPRESSIONS',
          source: 'platform_api',
          ttlSeconds: 86_400,
        }),
        expect.objectContaining({
          platform: 'meta',
          currency: 'GBP',
          minDailyBudget: 3.72,
          objective: 'OFFSITE_CONVERSIONS',
          source: 'platform_api',
          ttlSeconds: 86_400,
        }),
      ],
      expect.any(AbortSignal)
    );
  });

  it('never throws when memoryKnowledgeWriter rejects or throws synchronously', async () => {
    const rejectingWriter: MemoryKnowledgeWriter = {
      writePlatformMinimums: vi.fn().mockRejectedValue(new Error('memory-api down')),
      writeCreativeCase: vi.fn().mockResolvedValue(null),
    };
    const throwingWriter: MemoryKnowledgeWriter = {
      writePlatformMinimums: vi.fn().mockImplementation(() => {
        throw new Error('sync failure');
      }),
      writeCreativeCase: vi.fn().mockResolvedValue(null),
    };
    const platformMinimums = vi.fn().mockResolvedValue({
      ok: true,
      platform: 'meta',
      currency: 'USD',
      source: 'platform_api',
      endpoint: 'GET /act_1/minimum_budgets',
      asOf: '2026-11-29T10:00:00Z',
      unit: 'daily',
      fields: { min_daily_budget_high_freq: 1.0 },
    });
    const verb = verbByName('ads.platform_minimums')!;

    for (const writer of [rejectingWriter, throwingWriter]) {
      const executor = new DomainLimbExecutor(
        { execute: vi.fn(), platformMinimums } as never,
        await acceptedResearchRuntime(),
        {},
        writer
      );
      const res = await executor.execute(
        { callId: 'pm2', verb, args: { platform: 'meta' }, idempotencyKey: 'k-pm2' },
        {
          workspaceId: 'seedbed',
          userId: TEST_USER_ID,
          goalId: TEST_GOAL_ID,
          threadId: TEST_THREAD_ID,
          traceId: 'trace-pm2',
          signal: new AbortController().signal,
          approval: { status: 'granted', resume: { askId: 'a-pm2', choice: 'approve' } },
          domainState: {},
        }
      );
      expect(res.ok).toBe(true);
    }
  });

  it('writes back sourced/dated research plan.minimums with 7-day TTL on creative.draft_post', async () => {
    const writePlatformMinimums = vi.fn().mockResolvedValue(undefined);
    const writeCreativeCase = vi.fn().mockResolvedValue(null);
    const executor = new DomainLimbExecutor(
      { execute: vi.fn() } as never,
      await acceptedResearchRuntime(),
      {},
      { writePlatformMinimums, writeCreativeCase }
    );
    const verb = verbByName('creative.draft_post')!;
    const res = await executor.execute(
      {
        callId: 'cd1',
        verb,
        args: {
          platform: 'reddit',
          headline: 'Clear, direct headline',
          body: 'Concise body copy for testing.',
          cta: 'Learn more',
          landingPageUrl: TEST_LANDING_URL,
          plan: {
            platform: 'reddit',
            successMetric: 'clicks',
            dailyBudget: 5,
            durationDays: 7,
            minimums: [
              {
                platform: 'reddit',
                source: 'research',
                url: 'https://redditinc.com/ads-help',
                quote: 'The minimum daily budget is $5 USD per ad group.',
                sourceAmount: 5,
                sourceCurrency: 'USD',
                minDailyBudget: 5,
              },
            ],
          },
        },
        idempotencyKey: 'k-cd1',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-cd1',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-cd1', choice: 'approve' } },
        domainState: {
          readPages: {
            'https://redditinc.com/ads-help': {
              url: 'https://redditinc.com/ads-help',
              retrievedAt: '2026-11-29T09:00:00Z',
              text: 'The minimum daily budget is $5 USD per ad group.',
            },
          },
        },
      }
    );

    expect(res.ok).toBe(true);
    expect(writePlatformMinimums).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          platform: 'reddit',
          currency: 'USD',
          minDailyBudget: 5,
          source: 'research',
          sourceRef: 'https://redditinc.com/ads-help',
          asOf: '2026-11-29T09:00:00Z',
          ttlSeconds: 604_800,
          workspaceId: 'seedbed',
        }),
      ],
      expect.any(AbortSignal)
    );
  });

  it('HttpMemoryKnowledgeWriter sends PUT /v1/knowledge/platforms with Bearer token and swallows fetch errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const writer = new HttpMemoryKnowledgeWriter({
      baseUrl: 'http://memory-api:3800/',
      token: 'svc-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(
      writer.writePlatformMinimums([
        {
          platform: 'meta',
          currency: 'GBP',
          minDailyBudget: 0.78,
          objective: 'LINK_CLICKS',
          source: 'platform_api',
          asOf: '2026-11-29T10:00:00.000Z',
          ttlSeconds: 86_400,
        },
      ])
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledWith(
      'http://memory-api:3800/v1/knowledge/platforms',
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Authorization: 'Bearer svc-token',
        }),
        body: expect.stringContaining('"asOf":"2026-11-29T10:00:00.000Z"'),
      })
    );
    const firstBody = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body ?? '{}'));
    expect(firstBody).not.toHaveProperty('workspaceId');

    await expect(
      writer.writePlatformMinimums([
        {
          platform: 'meta',
          currency: 'GBP',
          minDailyBudget: 0.78,
          objective: 'LINK_CLICKS',
          source: 'platform_api',
          asOf: '2026-11-29T10:00:00.000Z',
          ttlSeconds: 86_400,
        },
      ])
    ).resolves.toBeUndefined();
  });
});

describe('creative tools invariants', () => {
  it('creative.search_cases returns empty when memory unavailable', async () => {
    const executor = new DomainLimbExecutor(
      { execute: vi.fn() } as never,
      await acceptedResearchRuntime(),
      {},
      undefined,
      undefined
    );
    const verb = verbByName('creative.search_cases')!;
    const res = await executor.execute(
      {
        callId: 'c-search',
        verb,
        args: { query: 'test query' },
        idempotencyKey: 'k-search',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-search',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-search', choice: 'approve' } },
        domainState: {},
      }
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect((res.data as { cases: unknown[] }).cases).toEqual([]);
  });

  it('creative.save_learning sends proofAvailable as a string on the write path', async () => {
    const writeCreativeCase = vi.fn().mockResolvedValue({ id: 'case-str' });
    const executor = new DomainLimbExecutor(
      { execute: vi.fn() } as never,
      await acceptedResearchRuntime(),
      {},
      { writePlatformMinimums: vi.fn(), writeCreativeCase }
    );
    const verb = verbByName('creative.save_learning')!;
    const res = await executor.execute(
      {
        callId: 'c-str',
        verb,
        args: {
          title: 'String proof case',
          situation: {
            businessType: 'B2B SaaS',
            audience: 'developers',
            goal: 'traffic',
            platform: 'reddit',
            proofAvailable: '  customer reviews  ',
          },
          strong_example: 'Strong copy here',
          why_it_works: 'Why it works',
          principles: ['principle1'],
        },
        idempotencyKey: 'k-str',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-str-proof',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-str', choice: 'approve' } },
        domainState: {},
      }
    );
    expect(res.ok).toBe(true);
    expect(writeCreativeCase).toHaveBeenCalledWith(
      expect.objectContaining({
        situation: expect.objectContaining({ proofAvailable: 'customer reviews' }),
      }),
      expect.any(AbortSignal)
    );
  });

  it('creative.save_learning converts legacy boolean proofAvailable on the write path', async () => {
    const writeCreativeCase = vi.fn().mockResolvedValue({ id: 'case-bool' });
    const executor = new DomainLimbExecutor(
      { execute: vi.fn() } as never,
      await acceptedResearchRuntime(),
      {},
      { writePlatformMinimums: vi.fn(), writeCreativeCase }
    );
    const verb = verbByName('creative.save_learning')!;
    await executor.execute(
      {
        callId: 'c-bool',
        verb,
        args: {
          title: 'Bool proof case',
          situation: {
            businessType: 'B2B SaaS',
            audience: 'developers',
            goal: 'traffic',
            platform: 'reddit',
            proofAvailable: true,
          },
          strong_example: 'Strong copy here',
          why_it_works: 'Why it works',
          principles: ['principle1'],
        },
        idempotencyKey: 'k-bool',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-bool-proof',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-bool', choice: 'approve' } },
        domainState: {},
      }
    );
    expect(writeCreativeCase).toHaveBeenCalledWith(
      expect.objectContaining({
        situation: expect.objectContaining({ proofAvailable: 'available' }),
      }),
      expect.any(AbortSignal)
    );
  });

  it('creative.save_learning enforces rate limit of 3 per run', async () => {
    const writeCreativeCase = vi.fn().mockResolvedValue({ id: 'case-123' });
    const executor = new DomainLimbExecutor(
      { execute: vi.fn() } as never,
      await acceptedResearchRuntime(),
      {},
      { writePlatformMinimums: vi.fn(), writeCreativeCase }
    );
    const verb = verbByName('creative.save_learning')!;
    const args = {
      title: 'Test Case',
      situation: {
        businessType: 'B2B SaaS',
        stage: 'growth',
        audience: 'developers',
        goal: 'traffic',
        platform: 'reddit',
        proofAvailable: 'customer reviews',
      },
      weak_example: 'Weak copy here',
      strong_example: 'Strong copy here',
      why_it_works: 'Why it works',
      principles: ['principle1', 'principle2'],
    };
    const ctx = {
      workspaceId: 'seedbed',
      userId: TEST_USER_ID,
      goalId: TEST_GOAL_ID,
      threadId: TEST_THREAD_ID,
      traceId: 'trace-rate-limit',
      signal: new AbortController().signal,
      approval: { status: 'granted' as const, resume: { askId: 'a-rl', choice: 'approve' as const } },
      domainState: {},
    };

    const res1 = await executor.execute({ callId: 'c1', verb, args, idempotencyKey: 'k1' }, ctx);
    expect(res1.ok).toBe(true);
    if (res1.ok) expect((res1.data as { remaining: number }).remaining).toBe(2);

    const res2 = await executor.execute({ callId: 'c2', verb, args, idempotencyKey: 'k2' }, ctx);
    expect(res2.ok).toBe(true);
    if (res2.ok) expect((res2.data as { remaining: number }).remaining).toBe(1);

    const res3 = await executor.execute({ callId: 'c3', verb, args, idempotencyKey: 'k3' }, ctx);
    expect(res3.ok).toBe(true);
    if (res3.ok) expect((res3.data as { remaining: number }).remaining).toBe(0);

    const res4 = await executor.execute({ callId: 'c4', verb, args, idempotencyKey: 'k4' }, ctx);
    expect(res4.ok).toBe(false);
    if (!res4.ok) expect(res4.code).toBe('rate_limit');
  });

  it('creative.save_learning returns success when memory unavailable (fail-soft)', async () => {
    const executor = new DomainLimbExecutor(
      { execute: vi.fn() } as never,
      await acceptedResearchRuntime(),
      {},
      undefined,
      undefined
    );
    const verb = verbByName('creative.save_learning')!;
    const res = await executor.execute(
      {
        callId: 'c-save',
        verb,
        args: {
          title: 'Test',
          situation: {
            businessType: 'SaaS',
            audience: 'users',
            goal: 'traffic',
            platform: 'meta',
            proofAvailable: 'none',
          },
          strong_example: 'Strong',
          why_it_works: 'Why',
          principles: ['p1'],
        },
        idempotencyKey: 'k-save',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-save',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-save', choice: 'approve' } },
        domainState: {},
      }
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect((res.data as { saved: boolean }).saved).toBe(false);
  });

  it('creative tools never spend (requiresApproval: false, risk: low)', () => {
    const searchVerb = verbByName('creative.search_cases')!;
    const saveVerb = verbByName('creative.save_learning')!;
    
    expect(searchVerb.requiresApproval).toBe(false);
    expect(searchVerb.risk).toBe('low');
    expect(searchVerb.sideEffecting).toBe(false);
    
    expect(saveVerb.requiresApproval).toBe(false);
    expect(saveVerb.risk).toBe('low');
  });

  it('uses operator-approved plan/oneClick bounds instead of an earlier pre-minimums lastPlannerResult dailyBudget', async () => {
    const adsExecute = vi.fn().mockResolvedValue({
      ok: true,
      data: { commandId: 'cmd-discord', probaCampaignId: 'camp-discord', status: 'succeeded' },
    });
    const executor = new DomainLimbExecutor({ execute: adsExecute } as never, await acceptedResearchRuntime());
    const createVerb = verbByName('ads.create_campaign')!;

    const res = await executor.execute(
      {
        callId: 'c-discord',
        verb: createVerb,
        args: {
          name: 'Discord Meta Cell',
          landingPageUrl: TEST_LANDING_URL,
          dailyBudget: 3.84,
          lifetimeBudget: 19.2,
          currency: 'GBP',
          platform: 'meta',
          objective: 'OUTCOME_TRAFFIC',
          schedule: {
            startTime: new Date(Date.now() + 3_600_000).toISOString(),
            endTime: new Date(Date.now() + 5 * 86_400_000).toISOString(),
          },
        },
        idempotencyKey: 'k-discord',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-discord',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-discord', choice: 'approve' } },
        domainState: {
          lastPlannerResult: {
            dailyBudget: 3.57,
            totalBudget: 25,
            platforms: ['meta', 'reddit'],
            objective: 'OUTCOME_TRAFFIC',
          },
          approvedPlan: {
            durationDays: 5,
            lifetimeBudget: 24.55,
            cells: [
              { platform: 'meta', dailyBudget: 3.84 },
              { platform: 'reddit', dailyBudget: 1.07 },
            ],
          },
        },
      }
    );

    expect(res.ok).toBe(true);
    expect(adsExecute).toHaveBeenCalledTimes(1);
  });

  it('blocks redundant web.search minimum-budget queries after ads.platform_minimums and caps creative.list_assets at 2 per run', async () => {
    const executor = new DomainLimbExecutor({ execute: vi.fn() } as never, await acceptedResearchRuntime());
    const searchVerb = verbByName('web.search')!;
    const searchRes = await executor.execute(
      {
        callId: 'ws-min',
        verb: searchVerb,
        args: { query: 'Reddit Ads minimum daily budget requirement', maxResults: 5 },
        idempotencyKey: 'k-ws-min',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-ws-min',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-ws-min', choice: 'approve' } },
        domainState: { platformMinimums: { reddit: { ok: false, code: 'not_exposed_by_platform_api' } } },
      }
    );
    expect(searchRes.ok).toBe(false);
    if (!searchRes.ok) expect(searchRes.code).toBe('minimum_lookup_unnecessary');

    const listVerb = verbByName('creative.list_assets')!;
    const listRes = await executor.execute(
      {
        callId: 'la-cap',
        verb: listVerb,
        args: { tag: 'desk' },
        idempotencyKey: 'k-la-cap',
      },
      {
        workspaceId: 'seedbed',
        userId: TEST_USER_ID,
        goalId: TEST_GOAL_ID,
        threadId: TEST_THREAD_ID,
        traceId: 'trace-la-cap',
        signal: new AbortController().signal,
        approval: { status: 'granted', resume: { askId: 'a-ws-min', choice: 'approve' } },
        domainState: { listAssetsCallCount: 2, assetsReviewed: true },
      }
    );
    expect(listRes.ok).toBe(false);
    if (!listRes.ok) expect(listRes.code).toBe('asset_lookup_budget_reached');
  });
});
