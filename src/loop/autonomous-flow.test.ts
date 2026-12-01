import { describe, expect, it } from 'vitest';
import { LoopCoordinator } from './coordinator.js';
import { runBriefText } from './brief.js';
import {
  AutonomousCircuitBreaker,
  MAX_AUTONOMOUS_WAKES_PER_DAY,
} from './autonomous-circuit-breaker.js';
import { MemoryRunStore } from '../adapters/memory-run-store.js';
import { FailClosedApprovalGate } from '../adapters/fail-closed-approval.js';
import { CatalogPolicyEngine } from '../limbs/policy.js';
import { DomainLimbExecutor } from '../limbs/dispatcher.js';
import { SystemClock } from '../adapters/system-clock.js';
import { MemoryAuditPublisher } from '../testing/memory-audit.js';
import { testConfig } from '../testing/config.js';
import { RecordingAdsDomain, ScriptedContextPort, ScriptedLlmClient } from '../testing/doubles.js';
import { testCaller, testRunRequest, testTurn } from '../testing/fixtures.js';
import { MemoryResearchStore } from '../research/memory-store.js';
import { MemoryAnalyticsStore } from '../analytics/memory-store.js';
import { MemoryActionOutcomeStore, MemoryActionPolicyStore } from '../action-policy/memory-store.js';
import { SourcedResearchProvider } from '../testing/research.js';

function makeCoordinator(llm: ScriptedLlmClient) {
  const ads = new RecordingAdsDomain();
  const runs = new MemoryRunStore('test');
  const researchStore = new MemoryResearchStore('test');
  const clock = new SystemClock();
  const loop = new LoopCoordinator({
    config: testConfig(),
    clock,
    audit: new MemoryAuditPublisher(),
    runs,
    llm,
    context: new ScriptedContextPort(),
    policy: new CatalogPolicyEngine(),
    approval: new FailClosedApprovalGate(),
    tools: new DomainLimbExecutor(ads, { provider: new SourcedResearchProvider(), store: researchStore, clock }),
    ads,
    researchStore,
    analyticsStore: new MemoryAnalyticsStore('test'),
    actionPolicyStore: new MemoryActionPolicyStore('test'),
    actionOutcomeStore: new MemoryActionOutcomeStore('test'),
  });
  return { loop, ads, runs };
}

function autonomousRequest(
  stepType: 'handle_execution_feedback' | 'autonomous_signal',
  payload: Record<string, unknown>,
  goalId: string
) {
  return testRunRequest({
    goalId,
    stepType,
    command: {
      kind: 'command',
      clientMsgId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
      type: 'send_message',
      payload: {
        text: `autonomous ${stepType}`,
        ...payload,
      },
      sentAt: new Date().toISOString(),
    },
  });
}

describe('autonomous step types & AI-to-ad-spend circuit breaker', () => {
  it('formats compact Goal State Card + trigger + remainingEnvelope in runBriefText', () => {
    const req = autonomousRequest(
      'handle_execution_feedback',
      {
        trigger: 'campaign.refused',
        goalStateCard: { status: 'active', activePlatforms: ['meta'] },
        remainingEnvelope: { remainingTotal: 65, currency: 'USD', remainingDays: 5 },
      },
      '11111111-1111-4111-8111-111111111001'
    );
    const text = runBriefText(req, {
      offeredTools: ['ads.create_campaign', 'ads.update_campaign', 'ads.pause_campaign', 'creative.draft_post'],
      deniedByGuardrails: [],
    });
    expect(text).toContain('[autonomous]');
    expect(text).toContain('Trigger: campaign.refused.');
    expect(text).toContain('"activePlatforms":["meta"]');
    expect(text).toContain('"remainingTotal":65');
  });

  it('runs handle_execution_feedback with bounded tools and completes on noop/hold explanation without full chat replay', async () => {
    const llm = new ScriptedLlmClient([
      testTurn({ message: { role: 'assistant', content: 'noop: holding remaining Meta budget; Reddit floor is under review.' } }),
    ]);
    const { loop } = makeCoordinator(llm);
    const req = autonomousRequest(
      'handle_execution_feedback',
      {
        trigger: 'campaign.refused',
        goalStateCard: { status: 'active', activeCampaigns: ['cmp_1'] },
        remainingEnvelope: { remainingTotal: 50, currency: 'USD' },
      },
      '11111111-1111-4111-8111-111111111002'
    );

    const snapshot = await loop.start(req, testCaller());
    expect(snapshot.status).toBe('completed');
    expect(llm.requests).toHaveLength(1);
    const offered = (llm.requests[0]?.tools ?? []).map((t) => t.name);
    expect(offered).toContain('ads.create_campaign');
    expect(offered).toContain('ads.update_campaign');
    expect(offered).toContain('ads.pause_campaign');
    expect(offered).toContain('creative.generate_media');
    expect(offered).toContain('creative.draft_post');
    expect(offered).not.toContain('research.gather');
    expect(offered).not.toContain('page.update');
  });

  it('enforces maxAutonomousWakesPerDay = 8 on autonomous_signal wakes before calling LLM', async () => {
    const goalId = '11111111-1111-4111-8111-111111111003';
    const llm = new ScriptedLlmClient(
      Array.from({ length: 10 }, () => testTurn({ message: { role: 'assistant', content: 'hold: metrics within bounds' } }))
    );
    const { loop } = makeCoordinator(llm);

    for (let i = 0; i < MAX_AUTONOMOUS_WAKES_PER_DAY; i += 1) {
      const snap = await loop.start(
        autonomousRequest(
          'autonomous_signal',
          {
            trigger: 'ctr_drop',
            goalStateCard: { status: 'active', ctr: 0.45 },
            remainingEnvelope: { remainingTotal: 100, currency: 'USD' },
            goalTotal: 100,
          },
          goalId
        ),
        testCaller()
      );
      expect(snap.status).toBe('completed');
    }
    expect(llm.requests).toHaveLength(MAX_AUTONOMOUS_WAKES_PER_DAY);

    const blocked = await loop.start(
      autonomousRequest(
        'autonomous_signal',
        {
          trigger: 'spend_milestone',
          goalStateCard: { status: 'active' },
          remainingEnvelope: { remainingTotal: 90, currency: 'USD' },
          goalTotal: 100,
        },
        goalId
      ),
      testCaller()
    );
    expect(blocked.status).toBe('blocked');
    expect((blocked.needs?.[0] as { message?: string } | undefined)?.message).toContain('Autonomous wake limit reached');
    // 9th wake must be blocked before any LLM call
    expect(llm.requests).toHaveLength(MAX_AUTONOMOUS_WAKES_PER_DAY);
  });

  it('caps autonomous AI cost at <= 5% of goalTotal when goalTotal is provided', async () => {
    const goalId = '11111111-1111-4111-8111-111111111004';
    const llm = new ScriptedLlmClient([
      testTurn({ message: { role: 'assistant', content: 'hold: watching ctr' }, cost: { estimate: 3.0, currency: 'USD', pricingVersion: 'v1' } }),
      testTurn({ message: { role: 'assistant', content: 'hold: watching spend' }, cost: { estimate: 2.5, currency: 'USD', pricingVersion: 'v1' } }),
      testTurn({ message: { role: 'assistant', content: 'should not run' }, cost: { estimate: 1.0, currency: 'USD', pricingVersion: 'v1' } }),
    ]);
    const { loop } = makeCoordinator(llm);

    const first = await loop.start(
      autonomousRequest(
        'autonomous_signal',
        {
          trigger: 'ctr_drop',
          goalStateCard: { status: 'active' },
          remainingEnvelope: { remainingTotal: 80, currency: 'USD', goalTotal: 100 },
        },
        goalId
      ),
      testCaller()
    );
    expect(first.status).toBe('completed');

    const second = await loop.start(
      autonomousRequest(
        'autonomous_signal',
        {
          trigger: 'spend_milestone',
          goalStateCard: { status: 'active' },
          remainingEnvelope: { remainingTotal: 60, currency: 'USD', goalTotal: 100 },
        },
        goalId
      ),
      testCaller()
    );
    expect(second.status).toBe('completed');

    // Cumulative autonomous AI cost is now $5.50 >= $5.00 (5% of $100 goalTotal); 3rd wake must block before LLM
    const third = await loop.start(
      autonomousRequest(
        'autonomous_signal',
        {
          trigger: 'watchdog.paused',
          goalStateCard: { status: 'paused' },
          remainingEnvelope: { remainingTotal: 60, currency: 'USD', goalTotal: 100 },
        },
        goalId
      ),
      testCaller()
    );
    expect(third.status).toBe('blocked');
    expect((third.needs?.[0] as { message?: string } | undefined)?.message).toContain('5% cap');
    expect(llm.requests).toHaveLength(2);
  });

  it('AutonomousCircuitBreaker unit checks enforce wake and 5% cost limits independently', () => {
    const cb = new AutonomousCircuitBreaker();
    expect(cb.checkWake({ goalKey: 'g1', dayKey: '2026-11-30', externalWakesToday: 8 })).toMatchObject({
      allowed: false,
      code: 'autonomous_wake_limit_exceeded',
    });
    expect(cb.checkWake({ goalKey: 'g1', dayKey: '2026-11-30', goalTotal: 200, externalSpentUsd: 10 })).toMatchObject({
      allowed: false,
      code: 'autonomous_ai_cost_cap_exceeded',
    });
    expect(cb.checkWake({ goalKey: 'g1', dayKey: '2026-11-30', goalTotal: 200, externalSpentUsd: 9.99 })).toEqual({
      allowed: true,
    });
  });
});
