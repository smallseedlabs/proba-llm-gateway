import { describe, expect, it } from 'vitest';
import { FALLBACK_SELF, runBriefText, runBudgetText } from './brief.js';
import { initialMessages } from './messages.js';
import { testRunRequest } from '../testing/fixtures.js';
import { userLanding } from '../testing/research.js';

const budget = { iteration: 1, maxIterations: 4, toolCalls: 0, maxToolCalls: 8, tokens: 0, maxTotalTokens: 20000 };
const none = { offeredTools: [], deniedByGuardrails: [] };

describe('run brief', () => {
  it('says where missing inputs come from instead of letting the model invent them', () => {
    const text = runBriefText(testRunRequest(), none);
    expect(text).toContain('Landing page: none supplied');
    expect(text).toContain('creative.draft_post');
    expect(text).toContain('saves it on the goal');
    expect(text).toContain('Hub analytics review');
  });

  it('reports connected platforms factually without scripting decisions', () => {
    const text = runBriefText(
      testRunRequest({ userSuppliedInput: { ...userLanding(), connectedPlatforms: ['reddit', 'meta'] } }),
      none
    );
    expect(text).toContain('Connected ad platforms in this workspace: reddit, meta.');
  });

  it('reports present inputs and tools, and leaves the choice of response to the model', () => {
    const text = runBriefText(testRunRequest({ userSuppliedInput: userLanding() }), {
      offeredTools: ['research.gather', 'ads.create_campaign'],
      deniedByGuardrails: [],
    });
    expect(text).toMatch(/Landing page: https:\/\/.+ \(operator-supplied\)/);
    expect(text).toContain('Post copy: operator-approved copy is saved on the goal');
    expect(text).toContain('Tools you can call now: research.gather, ads.create_campaign. Every one except research.gather raises an approval card');
    expect(text).toContain('an answer, an explanation, a clarifying question, a proposal, or a tool call');
    expect(text).toContain('If an action is blocked, say why and what would unblock it.');
    expect(text).not.toMatch(/always|must end|Loop \d/i);
  });

  it('states the budget used vs the bounds, and asks for the best response on the last allowed loop', () => {
    expect(runBudgetText({ ...budget, iteration: 2, toolCalls: 1, tokens: 1200 })).toBe(
      '[run budget] Loop 2 of at most 4; 1 of 8 tool calls used; 1200 of 20000 tokens used.'
    );
    expect(runBudgetText({ ...budget, iteration: 4 })).toContain('This is the last loop the budget allows');
  });

  it('uses the fallback self when the packet has none, keeping self first', () => {
    const [system] = initialMessages(undefined, testRunRequest(), none);
    expect(system?.content?.startsWith(`[self]\n${FALLBACK_SELF}`)).toBe(true);
    expect(system?.content).toContain('[run]');
  });

  it('H0-06: requires operator-supplied landingPageUrl without defaulting and never forces multi-platform spend', () => {
    const text = runBriefText(
      testRunRequest({
        userSuppliedInput: { connectedPlatforms: ['reddit', 'meta'] } as never,
      }),
      none
    );
    expect(text).toContain('Landing page: none supplied');
    expect(text).toContain('never invent or default a URL');
    expect(text).not.toContain('smallseedlabs.co.uk');
    expect(text).not.toContain('target BOTH Meta and Reddit');
    expect(text).not.toContain('Launch on ALL connected platforms');
  });
});

describe('no hardcoded marketing rules in the brief', () => {
  it('contains the grounding rule and invariants, not platform/CTA/format heuristics', () => {
    const text = runBriefText(undefined, { offeredTools: [], deniedByGuardrails: [] });
    expect(text).toContain('plan.evidence');
    expect(text).toContain('set plan.confidence to low');
    for (const banned of ['WATCH_NOW', 'SHOP_NOW', 'SIGN_UP', 'Instagram', 'Reel', 'img-*', 'Act decisively', 'prefer']) {
      expect(text).not.toContain(banned);
    }
  });
});
