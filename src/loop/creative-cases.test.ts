import { describe, it, expect, vi } from 'vitest';
import {
  fetchRelevantCases,
  formatCasesForBrief,
  CREATIVE_CORE_PRINCIPLES,
  searchCreativeCases,
  saveCreativeCase,
  type CreativeCaseContext,
} from './creative-cases.js';
import type { MemoryKnowledgeReader, MemoryKnowledgeWriter, CreativeCaseEntry } from '../adapters/memory-knowledge.js';

function mockCase(overrides: Partial<CreativeCaseEntry> = {}): CreativeCaseEntry {
  return {
    id: 'case-1',
    kind: 'creative_case',
    title: 'Test Case',
    situation: {
      businessType: 'B2B SaaS',
      stage: 'early-stage',
      audience: 'developers',
      goal: 'traffic',
      platform: 'reddit',
      proofAvailable: 'product demos',
    },
    weakExample: 'Our platform is the best solution for your needs',
    strongExample: 'Deploy to prod in 10 minutes, not 10 days',
    whyItWorks: 'Specific time benefit that developers care about',
    principles: ['specific benefit', 'audience pain'],
    outcome: 'CTR 2.3%',
    source: 'campaign_result',
    sourceRef: 'campaign-123',
    score: 0.9,
    ...overrides,
  };
}

describe('creative cases: fail-soft invariants', () => {
  it('fetchRelevantCases returns empty cases, logs, and continues when memory is down', async () => {
    const failingReader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockRejectedValue(new Error('memory service unavailable')),
      readPlatformMinimums: vi.fn(),
    };
    const warnings: string[] = [];

    const ctx: CreativeCaseContext = {
      goalText: 'Launch our developer tools product',
      researchFindings: 'API integration tools for SaaS teams',
      platform: 'reddit',
      goalMetric: 'traffic',
    };

    const result = await fetchRelevantCases(failingReader, ctx, undefined, {
      warn: (_obj, msg) => {
        if (msg) warnings.push(msg);
      },
    });
    expect(result.cases).toEqual([]);
    expect(result.ran).toBe(true);
    expect(result.error).toContain('memory service unavailable');
    expect(warnings.some((w) => w.includes('creative case retrieval failed'))).toBe(true);
  });

  it('searchCreativeCases propagates to reader', async () => {
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockResolvedValue([mockCase()]),
      readPlatformMinimums: vi.fn(),
    };

    const result = await searchCreativeCases(reader, { query: 'test', kind: 'creative_case', k: 4 });
    expect(result).toEqual([mockCase()]);
    expect(reader.searchCreativeCases).toHaveBeenCalledWith(
      { query: 'test', kind: 'creative_case', k: 4 },
      undefined
    );
  });

  it('saveCreativeCase returns null when memory write fails', async () => {
    const failingWriter: MemoryKnowledgeWriter = {
      writePlatformMinimums: vi.fn(),
      writeCreativeCase: vi.fn().mockResolvedValue(null),
    };

    const result = await saveCreativeCase(failingWriter, {
      title: 'Test',
      situation: {
        businessType: 'SaaS',
        stage: null,
        audience: 'users',
        goal: 'traffic',
        platform: 'meta',
        proofAvailable: 'none',
      },
      weakExample: null,
      strongExample: 'Strong copy',
      whyItWorks: 'Why',
      principles: ['principle1'],
      source: 'research',
      sourceRef: null,
    });

    expect(result).toBeNull();
  });

  it('formatCasesForBrief includes core principles when no cases', () => {
    const formatted = formatCasesForBrief([]);
    expect(formatted).toContain('creative guidance');
    expect(formatted).toContain('Hook');
    expect(formatted).toContain('Benefit');
    expect(formatted).toContain('Honesty');
  });

  it('formatCasesForBrief includes core principles with cases', () => {
    const formatted = formatCasesForBrief([mockCase()]);
    expect(formatted).toContain(CREATIVE_CORE_PRINCIPLES);
    expect(formatted).toContain('creative cases');
    expect(formatted).toContain('proof: product demos');
    expect(formatted).toContain('Ref: case:case-1');
    expect(formatted).toContain('Cite a case study as {source:"example", ref:"case:<id>"}');
  });

  it('parse/transport failure sets error so callers must not record a no-matching-cases need', async () => {
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockRejectedValue(new Error('creative case search parse failed: missing case object')),
      readPlatformMinimums: vi.fn(),
    };
    const result = await fetchRelevantCases(
      reader,
      { goalText: 'x', researchFindings: '', platform: 'meta' },
      undefined,
      { warn: () => {} }
    );
    expect(result.cases).toEqual([]);
    expect(result.error).toBeTruthy();
    // Mirrors run-loop gate: only record when empty AND no error.
    const shouldRecordNeed = result.cases.length === 0 && !result.error;
    expect(shouldRecordNeed).toBe(false);
  });

  it('true empty hit list has no error (eligible for no-matching-cases need)', async () => {
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockResolvedValue([]),
      readPlatformMinimums: vi.fn(),
    };
    const result = await fetchRelevantCases(reader, { goalText: 'x', researchFindings: '' });
    expect(result.cases).toEqual([]);
    expect(result.error).toBeUndefined();
    expect(result.cases.length === 0 && !result.error).toBe(true);
  });
});

describe('creative cases: injected text capping', () => {
  it('formatCasesForBrief caps total chars at MAX_TOTAL_CASE_TEXT_CHARS (2400)', () => {
    const longCases = Array.from({ length: 20 }, (_, i) => 
      mockCase({
        id: `case-${i}`,
        weakExample: 'y'.repeat(300),
        strongExample: 'z'.repeat(300),
        whyItWorks: 'a'.repeat(300),
      })
    );

    const formatted = formatCasesForBrief(longCases);
    expect(formatted.length).toBeLessThanOrEqual(2400);
  });

  it('formatCasesForBrief truncates long case examples in compactCase', () => {
    const longCase = mockCase({
      weakExample: 'x'.repeat(300),
      strongExample: 'y'.repeat(300),
    });

    const formatted = formatCasesForBrief([longCase]);
    
    expect(formatted).toContain('Strong:');
    
    const strongMatch = formatted.match(/Strong: "([^"]+)"/);
    
    if (strongMatch) {
      expect(strongMatch[1].length).toBeLessThanOrEqual(153);
    }
  });

  it('fetchRelevantCases caps results to 4', async () => {
    const manyCases = Array.from({ length: 20 }, (_, i) => mockCase({ id: `case-${i}` }));
    
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockResolvedValue(manyCases),
      readPlatformMinimums: vi.fn(),
    };

    const ctx: CreativeCaseContext = {
      goalText: 'Launch product',
      researchFindings: 'Developer tools',
      platform: 'reddit',
      goalMetric: 'traffic',
    };

    const result = await fetchRelevantCases(reader, ctx);
    expect(result.cases.length).toBeLessThanOrEqual(4);
    expect(result.ran).toBe(true);
    expect(result.error).toBeUndefined();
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
});

describe('creative cases: query building', () => {
  it('buildCaseQuery includes goal text and research findings', async () => {
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockResolvedValue([]),
      readPlatformMinimums: vi.fn(),
    };

    const ctx: CreativeCaseContext = {
      goalText: 'Launch our developer tools product to SaaS teams',
      researchFindings: 'API integration tools, pricing at $99/mo, 500+ customers',
      platform: 'reddit',
      goalMetric: 'traffic',
    };

    await fetchRelevantCases(reader, ctx);
    
    const searchCall = (reader.searchCreativeCases as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(searchCall).toBeDefined();
    
    const query = searchCall[0].query;
    expect(typeof query).toBe('string');
    expect(query.length).toBeGreaterThan(0);
    expect(query).toContain('Launch our developer tools');
    expect(query).toContain('API integration');
  });

  it('buildCaseQuery truncates long goal text to 200 chars', async () => {
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockResolvedValue([]),
      readPlatformMinimums: vi.fn(),
    };

    const ctx: CreativeCaseContext = {
      goalText: 'x'.repeat(500),
      researchFindings: 'findings',
      platform: 'reddit',
    };

    await fetchRelevantCases(reader, ctx);
    
    const query = (reader.searchCreativeCases as ReturnType<typeof vi.fn>).mock.calls[0][0].query;
    const goalTextInQuery = query.split(' ')[0];
    expect(goalTextInQuery.length).toBeLessThanOrEqual(200);
  });

  it('buildCaseQuery truncates research findings to 300 chars', async () => {
    const reader: MemoryKnowledgeReader = {
      searchCreativeCases: vi.fn().mockResolvedValue([]),
      readPlatformMinimums: vi.fn(),
    };

    const ctx: CreativeCaseContext = {
      goalText: 'Launch',
      researchFindings: 'y'.repeat(500),
      platform: 'reddit',
    };

    await fetchRelevantCases(reader, ctx);
    
    const query = (reader.searchCreativeCases as ReturnType<typeof vi.fn>).mock.calls[0][0].query;
    expect(query.length).toBeLessThanOrEqual(600);
  });
});
