import { describe, expect, it } from 'vitest';
import { checkCreativeDraft } from './creative-draft.js';
import { checkCreativeCraft, endsMidSentence, META_HEADLINE_MAX } from './creative-craft.js';
import { runBriefText } from '../loop/brief.js';

const research = { artifactId: '00000000-0000-4000-8000-000000000001', version: 1, findingIds: ['f1'], brandNames: ['Small Seed Labs'] };
const base = { userLandingPageUrl: 'https://example.com/', research };
const plan = { platform: 'meta', successMetric: 'clicks' };
const good = {
  headline: 'Stop re-keying documents by hand',
  body: 'Still re-keying documents and chasing approvals by hand? Tell us where the busywork piles up, and try early prototypes as they become usable. Join the community.',
  plan,
};

describe('creative craft gate (invariants)', () => {
  it('accepts a hook-led, benefit-headline draft', () => {
    expect(checkCreativeDraft(good, base).ok).toBe(true);
  });

  it('refuses a company-description opener and says what to do instead', () => {
    const r = checkCreativeDraft(
      { ...good, body: 'Small Seed Labs is a UK independent studio building Applied AI for enterprise operations. See how we work.' },
      base
    );
    expect(r).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect((r as { reason: string }).reason).toMatch(/problem/i);
    expect(checkCreativeCraft({ headline: 'Faster approvals', body: "We're a small studio that builds AI. Join us.", platform: 'meta' }).ok).toBe(false);
  });

  it('refuses generic filler even when the rest is fine', () => {
    for (const filler of ['No hype, no black boxes.', 'Take a look at how we work.', 'Have a look at what we build.']) {
      expect(checkCreativeDraft({ ...good, body: `${good.body} ${filler}` }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    }
  });

  it(`keeps Meta headlines to ${META_HEADLINE_MAX} characters; Reddit is not held to it`, () => {
    const long = 'Applied AI for enterprise operations teams everywhere';
    expect(long.length).toBeGreaterThan(META_HEADLINE_MAX);
    expect(checkCreativeDraft({ ...good, headline: long }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...good, headline: 'x'.repeat(META_HEADLINE_MAX) }, base).ok).toBe(true);
    expect(checkCreativeDraft({ ...good, headline: long, plan: { platform: 'reddit', successMetric: 'clicks' } }, base).ok).toBe(true);
  });

  it('does not let the brand name eat the headline', () => {
    expect(checkCreativeDraft({ ...good, headline: 'Less busywork — Small Seed Labs' }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
  });

  it('never ends mid-sentence', () => {
    expect(endsMidSentence('Chasing approvals by hand…')).toBe(true);
    expect(endsMidSentence('Chasing approvals by hand...')).toBe(true);
    expect(endsMidSentence('Chasing approvals and')).toBe(true);
    expect(endsMidSentence('Chasing approvals by hand.')).toBe(false);
    expect(endsMidSentence('Join the community')).toBe(false);
    expect(checkCreativeDraft({ ...good, body: `${good.body} See how the…` }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
  });

  it('never invents an offer: "free assessment" and discounts need a cited finding', () => {
    const offer = { ...good, body: 'Still re-keying documents by hand? Book a free assessment of where AI fits.' };
    expect(checkCreativeDraft(offer, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...offer, claims: [{ text: 'free assessment', findingId: 'not-a-finding' }] }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...offer, claims: [{ text: 'free preview access', findingId: 'f1' }] }, base).ok).toBe(true);
  });

  it('the brief keeps claim-free scoped to facts and demands a hook', () => {
    const brief = runBriefText(undefined, { offeredTools: ['creative.draft_post'], deniedByGuardrails: [] });
    expect(brief).toMatch(/never means bland/i);
    expect(brief).toMatch(/40 characters or fewer/);
    expect(brief).toMatch(/never invent an assessment/i);
  });
});
