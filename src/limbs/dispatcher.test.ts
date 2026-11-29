import { describe, expect, it, vi } from 'vitest';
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
          schedule: { startTime: '2026-12-01T00:00:00.000Z' },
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
            startTime: '2026-12-01T00:00:00.000Z',
            endTime: '2026-12-08T00:00:00.000Z',
          },
        }),
      })
    );
  });
});
