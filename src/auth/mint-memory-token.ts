import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import type { GatewaySigningKey } from './private-key.js';
import { SERVICE_TOKEN_MAX_TTL_SECONDS } from './constants.js';

/** proba-memory expects these exact constants (from packages/adapters/src/auth/context-bridge-verifiers.ts) */
const MEMORY_AUDIENCE = 'proba-memory';
const MEMORY_SERVICE_ISSUER = 'proba-context';
const MEMORY_SERVICE_SUBJECT = 'context-reader';

export interface MemoryServiceTokenSigner {
  readonly kid: string;
  mint(now?: Date): Promise<string>;
}

export interface MintMemoryTokenOptions {
  signingKey: GatewaySigningKey;
  ttlSeconds?: number;
  now?: () => Date;
}

/**
 * Mints the short-lived EdDSA service token proba-memory verifies on the knowledge routes
 * (POST /v1/knowledge/cases/search, POST /v1/knowledge/cases).
 * 
 * Fixed identities match memory-api's CONTEXT_SERVICE_ISSUER/AUDIENCE/CONTEXT_READER_ROLE constants.
 * TTL <= 120 seconds, same as other service tokens.
 */
export function createMemoryTokenSigner(options: MintMemoryTokenOptions): MemoryServiceTokenSigner {
  const now = options.now ?? (() => new Date());
  const ttl = Math.min(Math.max(1, options.ttlSeconds ?? 60), SERVICE_TOKEN_MAX_TTL_SECONDS);
  return {
    kid: options.signingKey.kid,
    async mint(at?: Date) {
      const iat = Math.floor((at ?? now()).getTime() / 1000);
      return new SignJWT({
        iss: MEMORY_SERVICE_ISSUER,
        aud: MEMORY_AUDIENCE,
        sub: MEMORY_SERVICE_SUBJECT,
        jti: randomUUID(),
        iat,
        exp: iat + ttl,
      })
        .setProtectedHeader({ alg: 'EdDSA', kid: options.signingKey.kid, typ: 'JWT' })
        .sign(options.signingKey.privateKey);
    },
  };
}
