import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { decodeProtectedHeader, decodeJwt } from 'jose';
import {
  HttpMemoryKnowledgeClient,
  toPlatformKnowledgeUpsertBody,
  type CreativeCaseEntry,
} from './memory-knowledge.js';
import { createMemoryTokenSigner } from '../auth/mint-memory-token.js';
import { writeTestSigningKeyFile } from '../testing/signing-key.js';
import { loadSigningPrivateKey } from '../auth/private-key.js';
import { formatCasesForBrief } from '../loop/creative-cases.js';

/**
 * Replica of memory-api `platformKnowledgeUpsertBodySchema` (schemas.ts:158-172).
 * Kept local so this test fails if the gateway PUT drifts from the strict contract.
 */
const platformKnowledgeUpsertBodySchema = z
  .object({
    platform: z.string().trim().min(1).max(64),
    objective: z.string().trim().min(1).max(128),
    currency: z.string().trim().min(1).max(16),
    field: z.string().trim().min(1).max(128).nullable().optional(),
    minDailyBudget: z.number().finite().min(0),
    source: z.string().trim().min(1).max(128),
    sourceUrl: z.string().trim().url().max(2048).nullable().optional(),
    quote: z.string().trim().min(1).max(2000).nullable().optional(),
    asOf: z
      .string()
      .datetime({ offset: true })
      .transform((v) => new Date(v).toISOString()),
    ttlSeconds: z.number().int().min(1).max(365 * 24 * 60 * 60).optional(),
    confidence: z.string().trim().min(1).max(32).nullable().optional(),
  })
  .strict();

/** Real memory-api search envelope: `{ cases: [{ case, score }] }` (serializer returns CreativeCaseSearchResult[]). */
function memoryApiCaseFixture(overrides: {
  title: string;
  proofAvailable: string;
  platform?: string;
  score?: number;
}): { case: Record<string, unknown>; score: number } {
  return {
    case: {
      id: `00000000-0000-4000-8000-${overrides.title.length.toString().padStart(12, '0')}`,
      kind: 'creative_case',
      title: overrides.title,
      situation: {
        businessType: 'B2B SaaS',
        stage: 'growth',
        audience: 'founders and ops managers',
        goal: 'signups',
        platform: overrides.platform ?? 'Meta',
        proofAvailable: overrides.proofAvailable,
      },
      weakExample: 'Transform your workflow. See what we are building.',
      strongExample: 'Cut manual reporting from 4 hours to 4 minutes. Book a demo.',
      whyItWorks: 'Specific measurable benefit in the first line with a clear CTA.',
      principles: ['hook-first', 'specific-benefit', 'clear-cta'],
      outcome: 'High engagement from a concrete ops-manager pain.',
      source: 'seed',
      sourceRef: null,
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
    },
    score: overrides.score ?? 0.91,
  };
}

const FOUR_CASE_RESPONSE = {
  cases: [
    memoryApiCaseFixture({ title: 'Meta Feed: B2B SaaS — Hook-first benefit', proofAvailable: 'product screenshots' }),
    memoryApiCaseFixture({ title: 'Meta Feed: Local service — Before/after', proofAvailable: 'before/after photos' }),
    memoryApiCaseFixture({ title: 'Meta Feed: New brand, no proof', proofAvailable: 'none' }),
    memoryApiCaseFixture({
      title: 'Reddit: AI tool for developers',
      proofAvailable: 'product demos',
      platform: 'Reddit',
    }),
  ],
};

function captureWarn() {
  const warnings: Array<{ msg: string; details: Record<string, unknown> }> = [];
  return {
    warnings,
    logger: {
      warn: (obj: Record<string, unknown> | string, msg?: string) => {
        if (typeof obj === 'string') warnings.push({ msg: obj, details: {} });
        else warnings.push({ msg: msg ?? '', details: obj });
      },
    },
  };
}

describe('HttpMemoryKnowledgeClient auth + fail-loud', () => {
  it('sends a short-lived EdDSA service JWT with correct kid on case search', async () => {
    const { file, kid } = await writeTestSigningKeyFile('gw-memory-1');
    const signingKey = await loadSigningPrivateKey(file, { envName: 'TEST', kid, nodeEnv: 'test' });
    const signer = createMemoryTokenSigner({ signingKey, ttlSeconds: 60 });

    let capturedAuth = '';
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(JSON.stringify({ cases: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      tokenSigner: signer,
      fetchImpl,
    });

    await client.searchCreativeCases({ query: 'hook first', kind: 'creative_case', k: 3 });

    expect(capturedAuth.startsWith('Bearer ')).toBe(true);
    const token = capturedAuth.slice('Bearer '.length);
    const header = decodeProtectedHeader(token);
    expect(header.kid).toBe('gw-memory-1');
    expect(header.alg).toBe('EdDSA');
    const claims = decodeJwt(token);
    expect(claims.iss).toBe('proba-context');
    expect(claims.aud).toBe('proba-memory');
    expect(claims.sub).toBe('context-reader');
    expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(120);
  });

  it('logs a warning and throws when case search returns non-OK (transport failure)', async () => {
    const { warnings, logger } = captureWarn();
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 401, statusText: 'Unauthorized' })) as unknown as typeof fetch;

    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
      logger,
    });

    await expect(client.searchCreativeCases({ query: 'x', kind: 'creative_case' })).rejects.toThrow(
      /creative case search failed/
    );
    expect(warnings.some((w) => w.msg.includes('creative case search failed') && w.details.status === 401)).toBe(true);
  });

  it('prefers tokenSigner over static token', async () => {
    const { file, kid } = await writeTestSigningKeyFile('prefer-signer');
    const signingKey = await loadSigningPrivateKey(file, { envName: 'TEST', kid, nodeEnv: 'test' });
    const signer = createMemoryTokenSigner({ signingKey, ttlSeconds: 30 });

    let capturedAuth = '';
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(JSON.stringify({ id: 'case-1' }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'should-not-be-used',
      tokenSigner: signer,
      fetchImpl,
    });

    await client.writeCreativeCase({
      kind: 'creative_case',
      title: 't',
      situation: {
        businessType: 'SaaS',
        stage: null,
        audience: 'devs',
        goal: 'signups',
        platform: 'meta',
        proofAvailable: 'none',
      },
      weakExample: null,
      strongExample: 'strong',
      whyItWorks: 'why',
      principles: ['hook'],
      source: 'research',
      sourceRef: null,
    });

    const token = capturedAuth.slice('Bearer '.length);
    expect(token).not.toBe('should-not-be-used');
    expect(decodeProtectedHeader(token).kid).toBe('prefer-signer');
  });
});

describe('creative case parsing invariants (proofAvailable string)', () => {
  it('parses the real memory-api response shape with string proofAvailable into 4 cases for the brief', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(FOUR_CASE_RESPONSE), { status: 200 })) as unknown as typeof fetch;
    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
    });

    const cases = await client.searchCreativeCases({ query: 'B2B SaaS Meta', kind: 'creative_case', k: 4 });
    expect(cases).toHaveLength(4);
    expect(cases.every((c) => typeof c.situation.proofAvailable === 'string')).toBe(true);
    expect(cases.map((c) => c.situation.proofAvailable)).toEqual([
      'product screenshots',
      'before/after photos',
      'none',
      'product demos',
    ]);

    const brief = formatCasesForBrief(cases);
    expect(brief).toContain('[creative cases]');
    expect(brief).toContain('proof: product screenshots');
    expect(brief).toContain('proof: none');
    expect(brief).toContain('limited proof');
  });

  it('accepts legacy boolean proofAvailable (true→available, false→none)', async () => {
    const first = FOUR_CASE_RESPONSE.cases[0]!.case;
    const third = FOUR_CASE_RESPONSE.cases[2]!.case;
    const firstSit = first.situation as Record<string, unknown>;
    const thirdSit = third.situation as Record<string, unknown>;
    const payload = {
      cases: [
        {
          case: {
            ...first,
            situation: { ...firstSit, proofAvailable: true },
          },
          score: 0.5,
        },
        {
          case: {
            ...third,
            situation: { ...thirdSit, proofAvailable: false },
          },
          score: 0.4,
        },
      ],
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })) as unknown as typeof fetch;
    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
    });

    const cases = await client.searchCreativeCases({ query: 'x', kind: 'creative_case' });
    expect(cases.map((c) => c.situation.proofAvailable)).toEqual(['available', 'none']);
  });

  it('write path sends proofAvailable as a trimmed string (default none)', async () => {
    let written: unknown;
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      written = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ id: 'case-1' }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
    });

    await client.writeCreativeCase({
      kind: 'creative_case',
      title: 'Learned case',
      situation: {
        businessType: 'SaaS',
        stage: null,
        audience: 'devs',
        goal: 'signups',
        platform: 'meta',
        proofAvailable: '  customer reviews  ',
      },
      weakExample: null,
      strongExample: 'strong',
      whyItWorks: 'why',
      principles: ['hook'],
      source: 'research',
      sourceRef: null,
    });

    expect(written).toMatchObject({
      situation: { proofAvailable: 'customer reviews' },
    });
    expect(typeof (written as { situation: { proofAvailable: unknown } }).situation.proofAvailable).toBe('string');
  });

  it('logs a warning for a malformed row and throws when none parse (retrieval error, not empty)', async () => {
    const { warnings, logger } = captureWarn();
    const payload = {
      cases: [
        { case: { title: 'bad', situation: { proofAvailable: 123 } }, score: 0.1 },
        { notACase: true, score: 0.2 },
      ],
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })) as unknown as typeof fetch;
    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
      logger,
    });

    await expect(client.searchCreativeCases({ query: 'x', kind: 'creative_case' })).rejects.toThrow(
      /parse failed/
    );
    expect(
      warnings.some(
        (w) =>
          w.msg.includes('dropped invalid rows') &&
          w.details.dropped === 2 &&
          w.details.parsed === 0 &&
          typeof w.details.firstReason === 'string'
      )
    ).toBe(true);
    expect(warnings.some((w) => w.msg.includes('cases present but none parsed'))).toBe(true);
  });

  it('keeps valid rows when a sibling row is malformed and logs the drop', async () => {
    const { warnings, logger } = captureWarn();
    const payload = {
      cases: [FOUR_CASE_RESPONSE.cases[0], { case: { title: 'bad-only' }, score: 0.1 }],
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })) as unknown as typeof fetch;
    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
      logger,
    });

    const cases = await client.searchCreativeCases({ query: 'x', kind: 'creative_case' });
    expect(cases).toHaveLength(1);
    expect(cases[0]?.situation.proofAvailable).toBe('product screenshots');
    expect(warnings.some((w) => w.msg.includes('dropped invalid rows') && w.details.dropped === 1)).toBe(true);
  });
});

describe('platform minimums HTTP contract', () => {
  it('GET omits workspaceId from the query string', async () => {
    let requestedUrl = '';
    const fetchImpl = vi.fn(async (url: string) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify({ entries: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
    });

    await client.readPlatformMinimums('seedbed-workspace', ['meta']);
    expect(requestedUrl).toContain('platform=meta');
    expect(requestedUrl).not.toContain('workspaceId');
  });

  it('PUT body passes the strict memory-api upsert schema (no workspaceId/sourceRef/observedAt)', async () => {
    let written: unknown;
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      written = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ entry: written }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
    });

    await client.writePlatformMinimums([
      {
        platform: 'meta',
        currency: 'GBP',
        minDailyBudget: 0.78,
        objective: 'LINK_CLICKS',
        source: 'platform_api',
        sourceRef: 'GET /act_1/minimum_budgets',
        asOf: '2026-11-29T10:00:00.000Z',
        ttlSeconds: 86_400,
        workspaceId: 'seedbed',
        observedAt: '2026-11-29T09:00:00.000Z',
      },
    ]);

    const parsed = platformKnowledgeUpsertBodySchema.safeParse(written);
    expect(parsed.success).toBe(true);
    expect(written).toEqual({
      platform: 'meta',
      objective: 'LINK_CLICKS',
      currency: 'GBP',
      minDailyBudget: 0.78,
      source: 'platform_api',
      asOf: '2026-11-29T10:00:00.000Z',
      ttlSeconds: 86_400,
    });
    expect(written).not.toHaveProperty('workspaceId');
    expect(written).not.toHaveProperty('sourceRef');
    expect(written).not.toHaveProperty('observedAt');
  });

  it('PUT maps research sourceRef URL to sourceUrl and validates via schema', () => {
    const body = toPlatformKnowledgeUpsertBody({
      platform: 'reddit',
      currency: 'USD',
      minDailyBudget: 5,
      objective: 'LINK_CLICKS',
      source: 'research',
      sourceRef: 'https://redditinc.com/policies/advertising',
      quote: 'daily budget must be at least $5',
      asOf: '2026-11-29T09:00:00.000Z',
      ttlSeconds: 604_800,
      workspaceId: 'seedbed',
    });
    const parsed = platformKnowledgeUpsertBodySchema.safeParse(body);
    expect(parsed.success).toBe(true);
    expect(body).toMatchObject({
      sourceUrl: 'https://redditinc.com/policies/advertising',
      quote: 'daily budget must be at least $5',
    });
  });

  it('logs truncated response body on platform minimums 4xx', async () => {
    const { warnings, logger } = captureWarn();
    const longBody = JSON.stringify({ error: 'invalid_query', details: 'x'.repeat(800) });
    const fetchImpl = vi.fn(async () => new Response(longBody, { status: 400, statusText: 'Bad Request' })) as unknown as typeof fetch;

    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
      logger,
    });

    await client.readPlatformMinimums('ws', ['meta']);
    const warn = warnings.find((w) => w.msg.includes('platform minimums read failed'));
    expect(warn?.details.status).toBe(400);
    expect(typeof warn?.details.body).toBe('string');
    expect(String(warn?.details.body).length).toBeLessThanOrEqual(503);
  });
});

describe('formatCasesForBrief proof string', () => {
  it('prints proof: <string> and marks /^none/ as limited proof', () => {
    const entry: CreativeCaseEntry = {
      kind: 'creative_case',
      title: 'No proof case',
      situation: {
        businessType: 'app',
        stage: null,
        audience: 'users',
        goal: 'installs',
        platform: 'Meta',
        proofAvailable: 'none',
      },
      weakExample: null,
      strongExample: 'strong',
      whyItWorks: 'why',
      principles: ['honesty'],
      source: 'seed',
      sourceRef: null,
    };
    const text = formatCasesForBrief([entry]);
    expect(text).toContain('proof: none');
    expect(text).toContain('limited proof');
  });
});
