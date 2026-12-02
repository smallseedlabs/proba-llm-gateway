import { describe, it, expect, vi } from 'vitest';
import { decodeProtectedHeader, decodeJwt } from 'jose';
import { HttpMemoryKnowledgeClient } from './memory-knowledge.js';
import { createMemoryTokenSigner } from '../auth/mint-memory-token.js';
import { writeTestSigningKeyFile } from '../testing/signing-key.js';
import { loadSigningPrivateKey } from '../auth/private-key.js';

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

  it('logs a warning and continues when case search returns non-OK', async () => {
    const warnings: Array<{ msg: string; details: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 401, statusText: 'Unauthorized' })) as unknown as typeof fetch;

    const client = new HttpMemoryKnowledgeClient({
      baseUrl: 'http://memory-api:3200',
      token: 'dev-token',
      fetchImpl,
      logger: {
        warn: (obj, msg) => {
          if (typeof obj === 'string') warnings.push({ msg: obj, details: {} });
          else warnings.push({ msg: msg ?? '', details: obj });
        },
      },
    });

    const cases = await client.searchCreativeCases({ query: 'x', kind: 'creative_case' });
    expect(cases).toEqual([]);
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
        proofAvailable: false,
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
