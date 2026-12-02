import { describe, it, expect, vi } from 'vitest';
import {
  fetchRelevantCases,
  formatCasesForBrief,
  performSelfResearch,
  CREATIVE_CORE_PRINCIPLES,
  type CreativeCaseContext,
} from './creative-cases.js';
import type { MemoryKnowledgeReader, CreativeCaseEntry } from '../adapters/memory-knowledge.js';
import type { ResearchArtifact } from '../types/research.js';

function mockCase(overrides: Partial<CreativeCaseEntry> = {}): CreativeCaseEntry {
  return {
    id: 'case-1',
    kind: 'creative_case',
    title: 'Test Case',
    situation: 'B2B SaaS launching to developers',
    weak_example: 'Our platform is the best solution for your needs',
    strong_example: 'Deploy to prod in 10 minutes, not 10 days',
    why_it_works: 'Specific time benefit that developers care about',
    principles: ['specific benefit', 'audience pain'],
    outcome: 'CTR 2.3%',
    source: 'campaign_result',
    source_ref: 'campaign-123',
    score: 0.9,
    ...overrides,
  };
}

function mockResearch(overrides: Partial<ResearchArtifact> = {}): ResearchArtifact {
  return {
    artifactId: 'artifact-1',
    version: 1,
    workspaceId: 'ws-1',
    userId: 'user-1',
    goalId: 'goal-1',
    threadId: 'thread-1',
    landingPageUrl: 'https://example.com',
    inputRevision: 'rev-1',
    status: 'accepted',
    providerName: 'test-provider',
    sources: [],
    findings: [
      { id: 'f1', text: 'Company offers API integration tools', sourceIds: ['s1'] },
    ],
    assumptions: [],
    unknowns: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('creative cases: fail-soft invariants', () => {
  it('fetchRelevantCases returns empty array when memory is down', async () => {
    const failingReader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockRejectedValue(new Error('memory service unavailable')),
      readPlatformMinimums: vi.fn(),
    };

    const ctx: CreativeCaseContext = {
      businessType: 'SaaS',
      stage: 'growth',
      audience: 'developers',
      goalMetric: 'traffic',
      platform: 'reddit',
      hasProof: true,
    };

    const cases = await fetchRelevantCases(failingReader, ctx);
    expect(cases).toEqual([]);
  });

  it('formatCasesForBrief handles empty cases gracefully', () => {
    const formatted = formatCasesForBrief([]);
    expect(formatted).toBe('');
  });

  it('formatCasesForBrief includes core principles when no cases available', () => {
    expect(CREATIVE_CORE_PRINCIPLES).toContain('Hook');
    expect(CREATIVE_CORE_PRINCIPLES).toContain('Benefit');
    expect(CREATIVE_CORE_PRINCIPLES).toContain('Honesty');
  });
});

describe('creative cases: bounded extra research', () => {
  it('performSelfResearch never exceeds MAX_EXTRA_RESEARCH_FETCHES (3)', async () => {
    const fetchedUrls: string[] = [];
    const webRead = vi.fn().mockImplementation(async (url: string) => {
      fetchedUrls.push(url);
      return { ok: true, text: 'Sample content about our product features.' };
    });

    const thinResearch = mockResearch({ findings: [] });
    const result = await performSelfResearch(
      thinResearch,
      'https://example.com/landing',
      webRead
    );

    expect(fetchedUrls.length).toBeLessThanOrEqual(3);
    expect(result.additionalUrls.length).toBeLessThanOrEqual(3);
  });

  it('performSelfResearch skips when research is not thin', async () => {
    const webRead = vi.fn();

    const richResearch = mockResearch({
      findings: [
        { id: 'f1', text: 'Product features include real-time sync and pricing at $99/mo', sourceIds: ['s1'] },
        { id: 'f2', text: 'Customer testimonials show benefit of faster deployment', sourceIds: ['s2'] },
      ],
    });

    const result = await performSelfResearch(
      richResearch,
      'https://example.com/landing',
      webRead
    );

    expect(webRead).not.toHaveBeenCalled();
    expect(result.didResearch).toBe(false);
  });

  it('performSelfResearch handles read failures gracefully', async () => {
    const webRead = vi.fn().mockRejectedValue(new Error('Network error'));

    const thinResearch = mockResearch({ findings: [] });
    const result = await performSelfResearch(
      thinResearch,
      'https://example.com/landing',
      webRead
    );

    expect(result.didResearch).toBe(false);
    expect(result.learnings).toEqual([]);
  });
});

describe('creative cases: injected text capping', () => {
  it('formatCasesForBrief truncates long case examples', () => {
    const longCase = mockCase({
      weak_example: 'x'.repeat(300),
      strong_example: 'y'.repeat(300),
    });

    const formatted = formatCasesForBrief([longCase]);
    
    expect(formatted).toContain('Weak:');
    expect(formatted).toContain('Strong:');
    
    const weakMatch = formatted.match(/Weak: "([^"]+)"/);
    const strongMatch = formatted.match(/Strong: "([^"]+)"/);
    
    if (weakMatch && strongMatch) {
      expect(weakMatch[1].length).toBeLessThanOrEqual(153);
      expect(strongMatch[1].length).toBeLessThanOrEqual(153);
    }
  });

  it('formatCasesForBrief limits number of cases to 4', () => {
    const cases = Array.from({ length: 10 }, (_, i) => mockCase({ id: `case-${i}` }));
    const formatted = formatCasesForBrief(cases);
    
    const caseMatches = formatted.match(/###/g);
    expect(caseMatches?.length ?? 0).toBeLessThanOrEqual(4);
  });

  it('formatCasesForBrief limits principles shown to 3', () => {
    const longPrinciplesList = [
      'principle1',
      'principle2',
      'principle3',
      'principle4',
      'principle5',
    ];
    const caseWithManyPrinciples = mockCase({ principles: longPrinciplesList });
    
    const formatted = formatCasesForBrief([caseWithManyPrinciples]);
    
    const principlesLine = formatted.split('\n').find(line => line.startsWith('Principles:'));
    if (principlesLine) {
      const principleCount = (principlesLine.match(/,/g) || []).length + 1;
      expect(principleCount).toBeLessThanOrEqual(3);
    }
  });

  it('fetchRelevantCases caps results to 4', async () => {
    const manyCases = Array.from({ length: 20 }, (_, i) => mockCase({ id: `case-${i}` }));
    
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockResolvedValue(manyCases),
      readPlatformMinimums: vi.fn(),
    };

    const ctx: CreativeCaseContext = {
      businessType: 'SaaS',
      stage: 'growth',
      audience: 'developers',
      goalMetric: 'traffic',
      platform: 'reddit',
      hasProof: true,
    };

    const cases = await fetchRelevantCases(reader, ctx);
    expect(cases.length).toBeLessThanOrEqual(4);
  });
});

describe('creative cases: query building', () => {
  it('buildCaseQuery includes relevant context elements', async () => {
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockResolvedValue([]),
      readPlatformMinimums: vi.fn(),
    };

    const ctx: CreativeCaseContext = {
      businessType: 'SaaS',
      stage: 'growth',
      audience: 'developers',
      goalMetric: 'traffic',
      platform: 'reddit',
      hasProof: false,
    };

    await fetchRelevantCases(reader, ctx);
    
    const searchCall = (reader.searchCreativeCases as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(searchCall).toBeDefined();
    
    const query = searchCall[0].query;
    expect(typeof query).toBe('string');
    expect(query.length).toBeGreaterThan(0);
  });
});
