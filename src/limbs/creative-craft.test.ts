import { describe, expect, it, vi } from 'vitest';
import { checkCreativeDraft } from './creative-draft.js';
import { endsMidSentence, META_HEADLINE_MAX } from './creative-craft.js';
import { runBriefText } from '../loop/brief.js';
import { critiqueCreativeDraft, parseCritique } from '../loop/creative-critique.js';
import type { LlmClient } from '../ports/llm-client.js';

const research = { artifactId: '00000000-0000-4000-8000-000000000001', version: 1, findingIds: ['f1'] };
const base = { userLandingPageUrl: 'https://example.com/', research };
const plan = { platform: 'meta', successMetric: 'clicks' };
const good = { headline: 'Fewer hours re-keying forms', body: 'Re-keying forms eats the week. Join the community and try early prototypes.', plan };

describe('code enforces invariants only', () => {
  it(`keeps Meta headlines to ${META_HEADLINE_MAX} characters; Reddit is not held to it`, () => {
    const long = 'x'.repeat(META_HEADLINE_MAX + 1);
    expect(checkCreativeDraft({ ...good, headline: long }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...good, headline: 'x'.repeat(META_HEADLINE_MAX) }, base).ok).toBe(true);
    expect(checkCreativeDraft({ ...good, headline: long, plan: { platform: 'reddit', successMetric: 'clicks' } }, base).ok).toBe(true);
  });

  it('never ends mid-sentence', () => {
    expect(endsMidSentence('Chasing approvals by hand…')).toBe(true);
    expect(endsMidSentence('Chasing approvals by hand...')).toBe(true);
    expect(endsMidSentence('Chasing approvals and')).toBe(true);
    expect(endsMidSentence('Chasing approvals by hand.')).toBe(false);
    expect(checkCreativeDraft({ ...good, body: `${good.body} See how the…` }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
  });

  it('never invents an offer: it must cite an accepted finding', () => {
    const offer = { ...good, body: 'Re-keying forms by hand? Book a free assessment of where AI fits.' };
    expect(checkCreativeDraft(offer, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...offer, claims: [{ text: 'free assessment', findingId: 'nope' }] }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...offer, claims: [{ text: 'free preview', findingId: 'f1' }] }, base).ok).toBe(true);
  });

  it('does NOT judge taste in code: a plain company description passes the invariants (the critique pass judges it)', () => {
    expect(checkCreativeDraft({ ...good, body: 'Acme is a small studio that builds software for operations teams.' }, base).ok).toBe(true);
  });

  it('the brief scopes claim-free to facts and points at the case studies, with no copy rules', () => {
    const brief = runBriefText(undefined, { offeredTools: ['creative.draft_post'], deniedByGuardrails: [] });
    expect(brief).toMatch(/limits FACTS only/);
    expect(brief).toMatch(/case studies/);
    expect(brief).not.toMatch(/no hype|take a look|first ~?125/i);
  });
});

describe('brain critique pass', () => {
  const fake = (content: string | Error): LlmClient =>
    ({ name: 'fake', complete: vi.fn(async () => { if (content instanceof Error) throw content; return { message: { role: 'assistant', content } }; }), ping: vi.fn() }) as unknown as LlmClient;
  const request = { traceId: '00000000-0000-4000-8000-000000000009', workspaceId: 'w', userId: '00000000-0000-4000-8000-000000000008' };
  const draft = { headline: 'h', body: 'b', plan: { platform: 'meta' } };

  it('returns the critic feedback on revise and accepts otherwise', async () => {
    const llm = fake('{"verdict":"revise","feedback":"Opens on the company, not the reader. See case:abc."}');
    expect(await critiqueCreativeDraft({ llm, request, draft, guidance: '[creative cases] x', landingPageUrl: 'https://example.com/' })).toEqual({ verdict: 'revise', feedback: 'Opens on the company, not the reader. See case:abc.' });
    const sent = (llm.complete as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(sent.messages[1]!.content).toContain('[creative cases] x');
    expect(await critiqueCreativeDraft({ llm: fake('{"verdict":"accept"}'), request, draft, guidance: undefined, landingPageUrl: undefined })).toEqual({ verdict: 'accept' });
  });

  it('shows the critic every platform headline and the page facts, so it can review each field per platform', async () => {
    const llm = fake('{"verdict":"accept"}');
    await critiqueCreativeDraft({
      llm,
      request,
      draft: { ...draft, variants: [{ platform: 'reddit', headline: 'Reddit hook', body: 'rb', ctaType: 'LEARN_MORE' }] },
      guidance: undefined,
      landingPageUrl: 'https://example.com/',
      pageFacts: 'page title: Example Co | Tagline',
    });
    const sent = (llm.complete as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { messages: Array<{ content: string }> };
    expect(sent.messages[1]!.content).toContain('page title: Example Co | Tagline');
    expect(sent.messages[1]!.content).toContain('Reddit hook');
    expect(sent.messages[0]!.content).toMatch(/EACH field/);
  });

  it('fails open: a broken or unavailable critic never blocks a draft', async () => {
    expect(parseCritique('not json')).toEqual({ verdict: 'accept' });
    expect(parseCritique('{"verdict":"revise"}')).toEqual({ verdict: 'accept' });
    expect(await critiqueCreativeDraft({ llm: fake(new Error('down')), request, draft, guidance: undefined, landingPageUrl: undefined })).toEqual({ verdict: 'accept' });
  });
});
