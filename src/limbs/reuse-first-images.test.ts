import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomainLimbExecutor } from './dispatcher.js';
import { verbByName } from './catalog.js';
import { checkCreativeDraft } from './creative-draft.js';
import { critiqueCreativeDraft } from '../loop/creative-critique.js';
import { extractImageCandidates, imageSourceExcerpt, isSameBrandSite, parseImageAlt } from '../research/page-assets.js';
import { formatImageCasesForBrief } from '../loop/creative-cases.js';
import type { LlmClient } from '../ports/llm-client.js';

function ctx(domainState: Record<string, unknown> = {}) {
  return {
    workspaceId: 'ws',
    userId: 'user',
    traceId: 'trace-img',
    signal: new AbortController().signal,
    approval: { status: 'granted' as const, resume: { askId: 'a1', choice: 'approve' as const } },
    domainState,
  };
}

describe('reuse-first image selection (invariants only; the brain judges relevance)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses paid generation before the brain has reviewed existing assets', async () => {
    const executor = new DomainLimbExecutor({ execute: vi.fn() } as never);
    const res = await executor.execute(
      { callId: 'c1', verb: verbByName('creative.generate_media')!, args: { kind: 'image', source: 'ai', prompt: 'A tired ops lead re-keying invoices at night' }, idempotencyKey: 'k1' },
      ctx()
    );
    expect(res).toMatchObject({ ok: false, code: 'assets_not_reviewed' });
  });

  it('never fills in a justification for the brain: missing justification/evidence is refused', async () => {
    vi.stubEnv('HUB_INTERNAL_URL', '');
    vi.stubEnv('HUB_INTERNAL_ASSET_TOKEN', '');
    const executor = new DomainLimbExecutor({ execute: vi.fn() } as never);
    const res = await executor.execute(
      { callId: 'c2', verb: verbByName('creative.generate_media')!, args: { kind: 'image', source: 'ai', prompt: 'A tired ops lead re-keying invoices at night' }, idempotencyKey: 'k2' },
      ctx({ assetsReviewed: true })
    );
    expect(res).toMatchObject({ ok: false, code: 'spend_gate_denied' });
  });

  it('the generate_media schema asks the brain for justification and evidence', () => {
    const schema = verbByName('creative.generate_media')!.parameters as { required?: string[]; properties: Record<string, unknown> };
    expect(schema.properties).toHaveProperty('justification');
    expect(schema.properties).toHaveProperty('evidence');
  });

  it('treats the brand site on another TLD as the same site, so its og:image can be reused', () => {
    expect(isSameBrandSite('https://smallseedlabs.com/og-image.png', 'https://www.smallseedlabs.co.uk/')).toBe(true);
    expect(isSameBrandSite('https://cdn.othersite.com/og.png', 'https://www.smallseedlabs.co.uk/')).toBe(false);
  });

  it('keeps og:image alt text so the brain and critic know what a page image shows', () => {
    const html = '<meta property="og:image" content="https://example.com/og.png"><meta property="og:image:alt" content="Ops team buried in paper forms">';
    const [first] = extractImageCandidates(html, 'https://example.com/');
    expect(first?.alt).toBe('Ops team buried in paper forms');
    expect(parseImageAlt(imageSourceExcerpt('og:image', 1200, 630, first?.alt))).toBe('Ops team buried in paper forms');
  });

  it('does not auto-attach a page image and requires a recorded decision with any image', () => {
    const research = { artifactId: '00000000-0000-4000-8000-000000000001', version: 1, findingIds: ['f1'], imageUrls: ['https://example.com/og.png'] };
    const base = { userLandingPageUrl: 'https://example.com/', research };
    const draft = { headline: 'Stop re-keying forms', body: 'Forms typed twice, every day.' };
    const none = checkCreativeDraft(draft, base);
    expect(none.ok && none.draft.imageUrl).toBeFalsy();
    expect(checkCreativeDraft({ ...draft, imageUrl: 'https://example.com/og.png' }, base).ok).toBe(false);
    expect(
      checkCreativeDraft({ ...draft, imageUrl: 'https://example.com/og.png', imageDecision: { choice: 'page_image', reason: 'Shows the paper pile from the hook.' } }, base)
    ).toMatchObject({ ok: true, draft: { imageDecision: { choice: 'page_image' } } });
  });
});

describe('critique judges the image', () => {
  const request = { traceId: '00000000-0000-4000-8000-000000000009', workspaceId: 'w', userId: '00000000-0000-4000-8000-000000000008' };
  it('sends what the image shows and how it was chosen, and the system prompt covers brand-name puns', async () => {
    const complete = vi.fn(async (_req: unknown) => ({ message: { role: 'assistant', content: '{"verdict":"revise","feedback":"The seedling only echoes the brand name."}' } }));
    const llm = { name: 'fake', complete, ping: vi.fn() } as unknown as LlmClient;
    const res = await critiqueCreativeDraft({
      llm,
      request,
      draft: { headline: 'Stop re-keying forms', body: 'b', plan: { platform: 'meta' } },
      guidance: undefined,
      landingPageUrl: 'https://example.com/',
      image: { url: 'https://v3.fal.media/x.png', choice: 'generated', origin: 'generated', shows: 'A seedling sprouting from a circuit board' },
    });
    expect(res).toEqual({ verdict: 'revise', feedback: 'The seedling only echoes the brand name.' });
    const sent = complete.mock.calls[0]![0] as unknown as { messages: Array<{ content: string }> };
    expect(sent.messages[1]!.content).toContain('A seedling sprouting from a circuit board');
    expect(sent.messages[0]!.content).toMatch(/brand name/);
  });

  it('formats ad-image cases under their own header', () => {
    const text = formatImageCasesForBrief([
      { id: 'c1', title: 'Ad image: handwritten line', platform: 'meta', principles: ['ad-image'], strongExample: 'Visual concept: x', whyItWorks: 'y' } as never,
    ]);
    expect(text).toContain('[image cases]');
    expect(text).toContain('Ad image: handwritten line');
  });
});
