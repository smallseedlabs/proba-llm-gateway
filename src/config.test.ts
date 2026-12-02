import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { ConfigError } from './errors.js';

describe('loadConfig', () => {
  it('refuses vendor LLM keys in this process', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', DEEPSEEK_API_KEY: 'secret' })).toThrow(ConfigError);
    expect(() => loadConfig({ NODE_ENV: 'test', LLM_API_KEY: 'secret' })).toThrow(/vendor keys do not belong/);
  });

  it('refuses public ingress', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', INGRESS_PUBLIC: 'true' })).toThrow(/no public ingress/);
  });

  it('defaults research HTTP fetch to off so citations cannot be invented', () => {
    expect(loadConfig({ NODE_ENV: 'test' }).research.httpFetchEnabled).toBe(false);
    expect(loadConfig({ NODE_ENV: 'test', RESEARCH_HTTP_FETCH: 'true' }).research.httpFetchEnabled).toBe(true);
  });

  it('defaults action policies to Hub approval with no live delegation', () => {
    const cfg = loadConfig({ NODE_ENV: 'test' });
    expect(cfg.actionPolicy.cooldownMs).toBeGreaterThan(0);
    expect(cfg.actionPolicy.storeDir).toBe('');
  });

  it('defaults analytics evaluator gates without inventing a spend ceiling', () => {
    const cfg = loadConfig({ NODE_ENV: 'test' });
    expect(cfg.analytics.maxAgeMs).toBe(6 * 60 * 60 * 1000);
    expect(cfg.analytics.minWindowCoverage).toBe(0.5);
    expect(cfg.analytics.maxProposalDailyBudget).toBeNull();
    expect(cfg.analytics.cooldownMs).toBeGreaterThan(0);
  });

  it('defaults unknown quota to allow_with_run_budget and rejects an invalid policy', () => {
    expect(loadConfig({ NODE_ENV: 'test' }).llm.quotaUnknownPolicy).toBe('allow_with_run_budget');
    expect(loadConfig({ NODE_ENV: 'test', LLM_QUOTA_UNKNOWN_POLICY: 'refuse' }).llm.quotaUnknownPolicy).toBe('refuse');
    expect(() => loadConfig({ NODE_ENV: 'test', LLM_QUOTA_UNKNOWN_POLICY: 'invent_zero' })).toThrow(
      /LLM_QUOTA_UNKNOWN_POLICY/
    );
  });

  const productionBase = {
    NODE_ENV: 'production',
    AUDIT_PUBLISHER: 'redis',
    REDIS_URL: 'redis://localhost:6379',
    HUB_SERVICE_PUBLIC_KEY_FILE: '/keys/hub.pub',
    HUB_ASSERTION_PUBLIC_KEY_FILE: '/keys/assertion.pub',
    GATEWAY_LLM_PRIVATE_KEY_FILE: '/keys/gateway.pem',
    GATEWAY_LLM_KEY_ID: 'gw-1',
    LLM_BASE_URL: 'http://llm:3600',
    CONTEXT_BRIDGE_URL: 'http://context:3500',
    RUN_STORE_DIR: '/data/runs',
    RESEARCH_STORE_DIR: '/data/research',
    ANALYTICS_STORE_DIR: '/data/analytics',
    ACTION_POLICY_STORE_DIR: '/data/action-policies',
    ACTION_OUTCOME_STORE_DIR: '/data/action-outcomes',
  } as const;

  it('refuses static MEMORY_API_TOKEN in production', () => {
    expect(() =>
      loadConfig({
        ...productionBase,
        MEMORY_API_TOKEN: 'static-token',
      })
    ).toThrow(/MEMORY_API_TOKEN is not allowed in production/);
  });

  it('requires service private key when MEMORY_API_URL is set in production', () => {
    expect(() =>
      loadConfig({
        ...productionBase,
        MEMORY_API_URL: 'http://memory-api:3200',
      })
    ).toThrow(/MEMORY_API_SERVICE_PRIVATE_KEY_FILE is required/);
  });

  it('requires MEMORY_API_SERVICE_KEY_ID when service key file is set', () => {
    expect(() =>
      loadConfig({
        ...productionBase,
        MEMORY_API_SERVICE_PRIVATE_KEY_FILE: '/keys/memory.pem',
      })
    ).toThrow(/MEMORY_API_SERVICE_KEY_ID is required/);
  });

  it('allows memory service key configuration in production', () => {
    const cfg = loadConfig({
      ...productionBase,
      MEMORY_API_URL: 'http://memory-api:3200',
      MEMORY_API_SERVICE_PRIVATE_KEY_FILE: '/keys/memory.pem',
      MEMORY_API_SERVICE_KEY_ID: 'memory-1',
    });
    expect(cfg.memoryApi?.serviceKeyFile).toBe('/keys/memory.pem');
    expect(cfg.memoryApi?.serviceKeyId).toBe('memory-1');
  });
});
