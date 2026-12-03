import { describe, expect, it } from 'vitest';
import { checkCreativeDraft, DEFAULT_CREATIVE_RULES } from '../limbs/creative-draft.js';
import { DEFAULT_PLAN_RULES } from '../limbs/plan-sections.js';
import {
  caseCitationForms,
  exampleAllowlistForRun,
  rememberRetrievedCases,
} from './creative-cases.js';

const research = { artifactId: '00000000-0000-4000-8000-000000000001', version: 1, findingIds: ['f1'] };
const base = {
  userLandingPageUrl: 'https://example.com/offer',
  research,
  creativeRules: DEFAULT_CREATIVE_RULES,
};
const draft = {
  headline: 'Waterproof boots for muddy UK trails',
  body: 'Light, grippy and dry on wet ground. Have a look before your next walk.',
};
const plan = { platform: 'meta' as const, successMetric: 'clicks' as const };
const BRIEF_CASE_ID = 'f43124a8-1111-4111-8111-111111111111';
const SEARCH_CASE_ID = 'a1b2c3d4-2222-4222-8222-222222222222';
const UNKNOWN_CASE_ID = 'deadbeef-9999-4999-8999-999999999999';

function planWithExample(ref: string) {
  return {
    ...draft,
    plan: {
      ...plan,
      confidence: 'medium' as const,
      evidence: [{ decision: 'creative', source: 'example' as const, ref, note: 'from case study' }],
    },
  };
}

function recordFrom(parts: {
  retrievalIds?: string[];
  searchCaseIds?: string[];
  contextRefs?: string[];
  searchVerb?: string;
}) {
  const domainState: Record<string, unknown> = {};
  if (parts.retrievalIds) {
    rememberRetrievedCases(
      domainState,
      parts.retrievalIds.map((id) => ({ id }))
    );
  }
  if (parts.contextRefs) {
    domainState.contextExampleIds = parts.contextRefs;
  }
  const toolTurns =
    parts.searchCaseIds && parts.searchCaseIds.length > 0
      ? [
          {
            verbName: parts.searchVerb ?? 'creative.search_cases',
            state: 'completed' as const,
            result: {
              ok: true as const,
              data: { cases: parts.searchCaseIds.map((id) => ({ id, title: 'Case' })), count: parts.searchCaseIds.length },
            },
          },
        ]
      : [];
  return { toolTurns, domainState };
}

describe('plan.evidence case citation allowlist', () => {
  it('accepts both bare id and case:<id> citation forms', () => {
    expect(caseCitationForms(BRIEF_CASE_ID)).toEqual([BRIEF_CASE_ID, `case:${BRIEF_CASE_ID}`]);
    expect(caseCitationForms(`case:${BRIEF_CASE_ID}`)).toEqual([`case:${BRIEF_CASE_ID}`, BRIEF_CASE_ID]);
  });

  it('a plan citing a case id from brief retrieval passes (bare or case: form)', () => {
    const allowlist = exampleAllowlistForRun(recordFrom({ retrievalIds: [BRIEF_CASE_ID] }));
    expect(allowlist).toEqual(expect.arrayContaining([BRIEF_CASE_ID, `case:${BRIEF_CASE_ID}`]));

    for (const ref of [BRIEF_CASE_ID, `case:${BRIEF_CASE_ID}`]) {
      const r = checkCreativeDraft(planWithExample(ref), {
        ...base,
        planRules: { ...DEFAULT_PLAN_RULES, exampleIds: allowlist },
      });
      expect(r).toMatchObject({ ok: true, draft: { plan: { evidence: [{ ref }] } } });
    }
  });

  it('a plan citing a case id from a search_cases tool result passes', () => {
    const allowlist = exampleAllowlistForRun(recordFrom({ searchCaseIds: [SEARCH_CASE_ID] }));
    const r = checkCreativeDraft(planWithExample(`case:${SEARCH_CASE_ID}`), {
      ...base,
      planRules: { ...DEFAULT_PLAN_RULES, exampleIds: allowlist },
    });
    expect(r).toMatchObject({ ok: true, draft: { plan: { evidence: [{ ref: `case:${SEARCH_CASE_ID}` }] } } });
  });

  it('also allowlists cases from creative.search tool turns', () => {
    const allowlist = exampleAllowlistForRun(
      recordFrom({ searchCaseIds: [SEARCH_CASE_ID], searchVerb: 'creative.search' })
    );
    expect(allowlist).toContain(`case:${SEARCH_CASE_ID}`);
  });

  it('refuses an id the run never saw', () => {
    const allowlist = exampleAllowlistForRun(
      recordFrom({ retrievalIds: [BRIEF_CASE_ID], searchCaseIds: [SEARCH_CASE_ID] })
    );
    const r = checkCreativeDraft(planWithExample(`case:${UNKNOWN_CASE_ID}`), {
      ...base,
      planRules: { ...DEFAULT_PLAN_RULES, exampleIds: allowlist },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toMatch(/not in this run's context/);
    }
  });

  it('resume path rebuilds the same allowlist from the run record (retrieval + tool turns + stored context)', () => {
    // Resume has no live packet; allowlist must come from domainState + toolTurns only.
    const record = recordFrom({
      retrievalIds: [BRIEF_CASE_ID],
      searchCaseIds: [SEARCH_CASE_ID],
      contextRefs: ['memory:m1'],
    });
    const resumeAllowlist = exampleAllowlistForRun(record);
    expect(resumeAllowlist).toEqual(
      expect.arrayContaining(['memory:m1', BRIEF_CASE_ID, `case:${BRIEF_CASE_ID}`, SEARCH_CASE_ID, `case:${SEARCH_CASE_ID}`])
    );

    expect(
      checkCreativeDraft(planWithExample(`case:${BRIEF_CASE_ID}`), {
        ...base,
        planRules: { ...DEFAULT_PLAN_RULES, exampleIds: resumeAllowlist },
      }).ok
    ).toBe(true);
    expect(
      checkCreativeDraft(planWithExample(`case:${SEARCH_CASE_ID}`), {
        ...base,
        planRules: { ...DEFAULT_PLAN_RULES, exampleIds: resumeAllowlist },
      }).ok
    ).toBe(true);
    expect(
      checkCreativeDraft(planWithExample('memory:m1'), {
        ...base,
        planRules: { ...DEFAULT_PLAN_RULES, exampleIds: resumeAllowlist },
      }).ok
    ).toBe(true);
    expect(
      checkCreativeDraft(planWithExample(`case:${UNKNOWN_CASE_ID}`), {
        ...base,
        planRules: { ...DEFAULT_PLAN_RULES, exampleIds: resumeAllowlist },
      }).ok
    ).toBe(false);
  });

  it('rememberRetrievedCases merges ids across retrievals for later validation / resume', () => {
    const domainState: Record<string, unknown> = {};
    rememberRetrievedCases(domainState, [{ id: BRIEF_CASE_ID }]);
    rememberRetrievedCases(domainState, [{ id: SEARCH_CASE_ID }, { id: BRIEF_CASE_ID }]);
    const allowlist = exampleAllowlistForRun({ toolTurns: [], domainState });
    expect(allowlist).toEqual(
      expect.arrayContaining([BRIEF_CASE_ID, `case:${BRIEF_CASE_ID}`, SEARCH_CASE_ID, `case:${SEARCH_CASE_ID}`])
    );
  });
});
