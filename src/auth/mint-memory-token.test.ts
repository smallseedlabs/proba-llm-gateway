import { describe, it, expect, beforeAll } from 'vitest';
import { decodeProtectedHeader, decodeJwt } from 'jose';
import { createMemoryTokenSigner } from './mint-memory-token.js';
import { writeTestSigningKeyFile } from '../testing/signing-key.js';
import { loadSigningPrivateKey } from './private-key.js';
import { SERVICE_TOKEN_MAX_TTL_SECONDS } from './constants.js';

describe('memory service token signer', () => {
  let signingKey: Awaited<ReturnType<typeof loadSigningPrivateKey>>;

  beforeAll(async () => {
    const { file, kid } = await writeTestSigningKeyFile('memory-test-1');
    signingKey = await loadSigningPrivateKey(file, { envName: 'TEST', kid, nodeEnv: 'test' });
  });

  it('mints EdDSA tokens with correct claims and kid', async () => {
    const signer = createMemoryTokenSigner({ signingKey, ttlSeconds: 60 });
    const token = await signer.mint();

    const header = decodeProtectedHeader(token);
    expect(header.alg).toBe('EdDSA');
    expect(header.kid).toBe('memory-test-1');
    expect(header.typ).toBe('JWT');

    const claims = decodeJwt(token);
    expect(claims.iss).toBe('proba-context');
    expect(claims.aud).toBe('proba-memory');
    expect(claims.sub).toBe('context-reader');
    expect(typeof claims.jti).toBe('string');
    expect(claims.jti).toBeTruthy();
    expect(typeof claims.iat).toBe('number');
    expect(typeof claims.exp).toBe('number');
    expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(SERVICE_TOKEN_MAX_TTL_SECONDS);
    expect(claims.exp! - claims.iat!).toBeGreaterThan(0);
  });

  it('signed token has short exp (<=120s) relative to iat', async () => {
    const now = new Date('2026-12-02T10:00:00.000Z');
    const expectedIat = Math.floor(now.getTime() / 1000);
    const signer = createMemoryTokenSigner({ signingKey, ttlSeconds: 60, now: () => now });
    const token = await signer.mint(now);

    const claims = decodeJwt(token);
    expect(claims.iat).toBe(expectedIat);
    expect(claims.exp).toBe(expectedIat + 60);
    expect(claims.exp! - claims.iat!).toBe(60);
    expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(120);
  });

  it('caps TTL at 120 seconds', async () => {
    const now = new Date('2026-12-02T10:00:00.000Z');
    const signer = createMemoryTokenSigner({ signingKey, ttlSeconds: 200, now: () => now });
    const token = await signer.mint(now);

    const claims = decodeJwt(token);
    expect(claims.exp! - claims.iat!).toBe(120);
  });

  it('includes kid from signing key', () => {
    const signer = createMemoryTokenSigner({ signingKey });
    expect(signer.kid).toBe('memory-test-1');
  });
});
