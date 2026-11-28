import { describe, expect, it } from 'vitest';
import { HttpAdsDomain } from './http.js';

describe('Ads read-only calls carry the run trace in a header, never in the body', () => {
  it('validate and preflight send x-trace-id when the run has one', async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const ads = new HttpAdsDomain({
      baseUrl: 'http://127.0.0.1:3800',
      allowedHosts: ['127.0.0.1'],
      nodeEnv: 'test',
      timeoutMs: 1000,
      signer: { kid: 'k', mint: async () => 'tok' },
      fetchImpl,
    });
    const traceId = '11111111-1111-4111-8111-111111111111';
    await ads.validateCampaign({ workspaceId: 'w', userId: 'u', traceId, platform: 'meta', targeting: { geolocations: ['GB'] } }).catch(() => undefined);
    await ads.preflight({ workspaceId: 'w', userId: 'u', traceId, mappingRequired: false }).catch(() => undefined);
    expect(seen.length).toBe(2);
    for (const s of seen) {
      expect(s.headers['x-trace-id']).toBe(traceId);
      expect(s.body).not.toContain(traceId);
    }
  });
});
