import { describe, expect, it } from 'vitest';
import { checkCreativeDraft, DEFAULT_CREATIVE_RULES } from './creative-draft.js';
import { clipAtWordBoundary, DEFAULT_PLAN_RULES as DEFAULT_PLAN_RULES_FOR_TEST, EVIDENCE_DECISION_MAX } from './plan-sections.js';
import { creativeRulesFrom, loadGuardrails, NO_GUARDRAILS } from '../guardrails/guardrails.js';
import { testConfig } from '../testing/config.js';

const research = { artifactId: '00000000-0000-4000-8000-000000000001', version: 1, findingIds: ['f1'] };
const base = { userLandingPageUrl: 'https://example.com/offer', research };
const ok = { headline: 'Waterproof boots for muddy UK trails', body: 'Tried them on the Pennine Way last month. Grippy, light, dry feet.' };

describe('creative.draft_post checks', () => {
  it('accepts a plain draft and binds the operator landing URL and accepted research', () => {
    const r = checkCreativeDraft(ok, base);
    expect(r).toMatchObject({ ok: true, draft: { type: 'TEXT', landingPageUrl: 'https://example.com/offer', researchArtifactId: research.artifactId } });
  });

  it('never defaults a landing URL and refuses a different one', () => {
    expect(checkCreativeDraft(ok, { ...base, userLandingPageUrl: undefined })).toMatchObject({ ok: false, code: 'user_input' });
    expect(checkCreativeDraft({ ...ok, landingPageUrl: 'https://evil.example/x' }, base)).toMatchObject({ ok: false, code: 'user_input' });
    expect(checkCreativeDraft({ ...ok, body: 'See https://other.example/deal' }, base)).toMatchObject({ ok: false, code: 'user_input' });
    expect(checkCreativeDraft({ ...ok, body: 'More at https://example.com/offer' }, base).ok).toBe(true);
  });

  it('requires accepted research before drafting', () => {
    expect(checkCreativeDraft(ok, { ...base, research: undefined })).toMatchObject({ ok: false, code: 'research_not_accepted' });
  });

  it('enforces length caps', () => {
    expect(checkCreativeDraft({ ...ok, headline: 'x'.repeat(301) }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...ok, body: '' }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
  });

  it('refuses banned phrases', () => {
    expect(checkCreativeDraft({ ...ok, headline: 'Guaranteed dry feet' }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...ok, body: 'Rated #1 by hikers' }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
  });

  it('refuses unsupported claims; claims must cite accepted findings', () => {
    const claimy = { ...ok, body: 'The lightest boot, 40% off this week.' };
    expect(checkCreativeDraft(claimy, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...claimy, claims: [{ text: '40% off', findingId: 'nope' }] }, base)).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...claimy, claims: [{ text: '40% off', findingId: 'f1' }] }, base).ok).toBe(true);
    // A product name with a digit is not a claim.
    expect(checkCreativeDraft({ ...ok, headline: 'Trailhead 2 boots for wet trails' }, base).ok).toBe(true);
  });

  it('enforces exact brand casing; a page image is used only when the brain chooses it, with a recorded decision', () => {
    const withAssets = {
      ...base,
      research: {
        ...research,
        brandNames: ['Small Seed Labs'],
        imageUrls: ['https://example.com/og.png', 'https://cdn.example.com/hero.jpg'],
      },
    };
    expect(checkCreativeDraft({ ...ok, headline: 'Built by small seed labs for wet trails' }, withAssets)).toMatchObject({
      ok: false,
      code: 'creative_invalid',
    });
    const noImage = checkCreativeDraft({ ...ok, headline: 'Built by Small Seed Labs for wet trails' }, withAssets);
    expect(noImage.ok).toBe(true);
    if (noImage.ok) expect(noImage.draft.imageUrl).toBeUndefined();
    const decision = { choice: 'page_image', reason: 'The hero shows a muddy trail, which is the hook.' };
    expect(checkCreativeDraft({ ...ok, imageUrl: 'https://cdn.example.com/hero.jpg' }, withAssets)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('imageDecision'),
    });
    const explicit = checkCreativeDraft({ ...ok, imageUrl: 'https://cdn.example.com/hero.jpg', imageDecision: decision }, withAssets);
    expect(explicit).toMatchObject({
      ok: true,
      draft: { imageUrl: 'https://cdn.example.com/hero.jpg', imageDecision: { choice: 'page_image' } },
    });
    expect(
      checkCreativeDraft({ ...ok, imageUrl: 'https://v3.fal.media/x.png', imageDecision: { ...decision, choice: 'page_image' } }, withAssets)
    ).toMatchObject({ ok: false });
    expect(checkCreativeDraft({ ...ok, imageUrl: 'https://example.com/unverified.png' }, withAssets)).toMatchObject({
      ok: false,
      code: 'creative_invalid',
    });
  });
});

describe('creative guardrails are tighten-only', () => {
  const limits = testConfig().limits;
  const file = (creative: Record<string, unknown>) => ({ schema: 'proba.gateway-guardrails/v1' as const, version: 't', verbs: {}, limits: {}, creative });

  it('lowers caps and adds banned phrases, never removing the code list', () => {
    const g = loadGuardrails({}, limits, { file: file({ maxHeadlineChars: 120, bannedPhrases: ['Cheapest'] }) });
    const rules = creativeRulesFrom(g);
    expect(rules.maxHeadlineChars).toBe(120);
    expect(rules.bannedPhrases).toContain('cheapest');
    expect(rules.bannedPhrases).toEqual(expect.arrayContaining([...DEFAULT_CREATIVE_RULES.bannedPhrases]));
    expect(checkCreativeDraft({ ...ok, headline: 'The cheapest boots' }, { ...base, rules }).ok).toBe(false);
    expect(creativeRulesFrom(NO_GUARDRAILS)).toEqual({ ...DEFAULT_CREATIVE_RULES, bannedPhrases: [...DEFAULT_CREATIVE_RULES.bannedPhrases] });
  });

  it('refuses a cap above the code lock', () => {
    expect(() => loadGuardrails({}, limits, { file: file({ maxHeadlineChars: 301 }) })).toThrow(/only tighten/);
    expect(() => loadGuardrails({}, limits, { file: file({ maxBodyChars: 10_001 }) })).toThrow(/only tighten/);
  });

  it('cannot set creative.draft_post to allow (the code requires approval)', () => {
    expect(() =>
      loadGuardrails({}, limits, { file: { schema: 'proba.gateway-guardrails/v1', version: 't', verbs: { 'creative.draft_post': 'allow' }, limits: {} } })
    ).toThrow(/loosen/);
  });
});

describe('plan card sections (targeting + defaults)', () => {
  it('accepts targeting and plan defaults with reasons and normalises names', () => {
    const r = checkCreativeDraft(
      {
        ...ok,
        targeting: { communities: ['r/UKhiking', 'hiking'], geolocations: ['gb'], languages: ['en'] },
        plan: { successMetric: 'clicks', successTarget: 200, durationDays: 14, reasons: { successMetric: 'chose clicks because the page has no signup form' } },
      },
      base
    );
    expect(r).toMatchObject({
      ok: true,
      draft: {
        targeting: { communities: ['UKhiking', 'hiking'], geolocations: ['GB'], languages: ['EN'] },
        plan: { platform: 'reddit', successMetric: 'clicks', successTarget: 200, durationDays: 14 },
      },
    });
  });

  it('accepts meta alongside reddit and refuses t5_ ids, unknown keys, unsupported platforms and over-long schedules', () => {
    expect(checkCreativeDraft({ ...ok, targeting: { communities: ['t5_abc'] } }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...ok, targeting: { bid: 5 } }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...ok, plan: { successMetric: 'clicks', platform: 'meta' } }, base).ok).toBe(true);
    expect(
      checkCreativeDraft(
        {
          ...ok,
          plan: {
            successMetric: 'clicks',
            platform: 'reddit',
            reasons: { platform: 'Chose Meta as the second card for broader reach.' },
          },
        },
        base
      )
    ).toMatchObject({ ok: false, code: 'creative_invalid' });
    expect(checkCreativeDraft({ ...ok, plan: { successMetric: 'clicks', platform: 'tiktok' } }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...ok, plan: { successMetric: 'clicks', durationDays: 365 } }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...ok, plan: { successMetric: 'vibes' } }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...ok, targeting: { communities: Array.from({ length: 26 }, (_, i) => `sub${i}x`) } }, base).ok).toBe(false);
  });

  it('accepts upload.wikimedia.org stock URLs for visual Meta creatives', () => {
    const res = checkCreativeDraft(
      {
        ...ok,
        imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Studio.jpg',
        imageDecision: { choice: 'reused_asset', assetId: 'ast_1', reason: 'Library stock photo of the studio, matches the hook.' },
        plan: { successMetric: 'clicks', platform: 'meta' },
      },
      base
    );
    expect(res.ok).toBe(true);
  });
});

describe('multi-platform plan cells', () => {
  const withReddit = { ...ok, variants: [{ platform: 'reddit', headline: 'Why AI pilots stall', body: 'Ops teams: what happens to your AI pilot once the demo ends?', ctaType: 'LEARN_MORE' }] };
  const cells = [{ platform: 'meta', dailyBudget: 5 }, { platform: 'reddit', dailyBudget: 5 }];
  it('accepts one cell per platform, summing to dailyBudget', () => {
    const r = checkCreativeDraft({ ...withReddit, plan: { platform: 'meta', successMetric: 'clicks', dailyBudget: 10, cells } }, base);
    expect(r).toMatchObject({ ok: true, draft: { plan: { dailyBudget: 10, cells } } });
    // dailyBudget defaults to the cell total
    expect(checkCreativeDraft({ ...withReddit, plan: { platform: 'meta', successMetric: 'clicks', cells } }, base)).toMatchObject({ ok: true, draft: { plan: { dailyBudget: 10 } } });
  });
  it('accepts a cell under 5/day, and refuses a sum that is not the total and a primary platform outside the cells', () => {
    const plan = { platform: 'meta', successMetric: 'clicks' };
    expect(checkCreativeDraft({ ...withReddit, plan: { ...plan, cells: [cells[0], { platform: 'reddit', dailyBudget: 3 }], dailyBudget: 8 } }, base).ok).toBe(true);
    expect(checkCreativeDraft({ ...withReddit, plan: { ...plan, dailyBudget: 12, cells } }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...withReddit, plan: { ...plan, cells: [{ platform: 'reddit', dailyBudget: 5 }] } }, base).ok).toBe(false);
  });
  it('refuses a plan that runs on another platform with no copy written for it', () => {
    const r = checkCreativeDraft({ ...ok, plan: { platform: 'meta', successMetric: 'clicks', cells } }, base);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('no copy written for it') });
  });
  it('checks variants like the main copy: no repeat of the primary platform, banned phrases or unsupported claims', () => {
    const p = { platform: 'meta', successMetric: 'clicks', cells };
    const v = (x: object) => checkCreativeDraft({ ...ok, plan: p, variants: [{ platform: 'reddit', headline: 'Why AI pilots stall', body: 'What happens to your AI pilot once the demo ends?', ...x }] }, base);
    expect(v({})).toMatchObject({ ok: true, draft: { variants: [{ platform: 'reddit', headline: 'Why AI pilots stall' }] } });
    expect(v({ platform: 'meta' }).ok).toBe(false);
    expect(v({ body: 'Used by 500 teams and trusted by leaders.' }).ok).toBe(false);
    expect(v({ body: 'See https://elsewhere.example/x for more' }).ok).toBe(false);
  });
  it('caps apply to the total across cells', () => {
    const planRules = { ...DEFAULT_PLAN_RULES_FOR_TEST, spendCaps: { dailyCap: 8 } };
    const r = checkCreativeDraft({ ...withReddit, plan: { platform: 'meta', successMetric: 'clicks', dailyBudget: 10, cells } }, { ...base, planRules });
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('above the daily cap 8') });
  });
  it('a Reddit cell on an Instagram destination is allowed (the platform decides; a rejection pauses only that cell)', () => {
    const ig = { ...base, userLandingPageUrl: 'https://www.instagram.com/reel/abc/' };
    expect(checkCreativeDraft({ ...withReddit, plan: { platform: 'meta', successMetric: 'clicks', cells } }, ig).ok).toBe(true);
  });
});

describe('plan grounding (evidence + confidence)', () => {
  const plan = { platform: 'meta', successMetric: 'clicks' };
  it('keeps evidence that cites accepted research or context examples, and confidence', () => {
    const r = checkCreativeDraft(
      { ...ok, plan: { ...plan, confidence: 'medium', evidence: [{ decision: 'platforms', source: 'research', ref: 'f1', note: 'audience on Meta' }, { decision: 'budget', source: 'example', ref: 'memory:m1' }] } },
      { ...base, planRules: { ...DEFAULT_PLAN_RULES_FOR_TEST, exampleIds: ['memory:m1'] } }
    );
    expect(r).toMatchObject({ ok: true, draft: { plan: { confidence: 'medium', evidence: [{ ref: 'f1' }, { ref: 'memory:m1' }] } } });
  });
  it('refuses evidence that cites research that is not accepted or an example not in context', () => {
    expect(checkCreativeDraft({ ...ok, plan: { ...plan, evidence: [{ decision: 'platforms', source: 'research', ref: 'nope' }] } }, base).ok).toBe(false);
    expect(
      checkCreativeDraft({ ...ok, plan: { ...plan, evidence: [{ decision: 'platforms', source: 'example', ref: 'memory:x' }] } }, { ...base, planRules: { ...DEFAULT_PLAN_RULES_FOR_TEST, exampleIds: [] } }).ok
    ).toBe(false);
  });
  it('keeps evidence that cites a creative case id from this run (bare or case: form)', () => {
    const caseId = 'f43124a8-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const exampleIds = [caseId, `case:${caseId}`];
    for (const ref of exampleIds) {
      expect(
        checkCreativeDraft(
          { ...ok, plan: { ...plan, confidence: 'medium', evidence: [{ decision: 'creative', source: 'example', ref }] } },
          { ...base, planRules: { ...DEFAULT_PLAN_RULES_FOR_TEST, exampleIds } }
        )
      ).toMatchObject({ ok: true, draft: { plan: { evidence: [{ ref }] } } });
    }
  });
  it('refuses an evidence title over the limit so the brain rewrites it whole, never cutting it', () => {
    const long = 'Claim-free, problem-first copy instead of invented metrics because the research shows nothing measured';
    const r = checkCreativeDraft({ ...ok, plan: { ...plan, confidence: 'medium', evidence: [{ decision: long, source: 'research', ref: 'f1' }] } }, base);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('short whole phrase') });
  });
  it('keeps a long evidence decision title intact, or clips on a word boundary with an ellipsis', () => {
    const full = 'Claim-free, understated copy instead of invented metrics';
    expect(full.length).toBeGreaterThan(40);
    const r = checkCreativeDraft(
      { ...ok, plan: { ...plan, confidence: 'medium', evidence: [{ decision: full, source: 'research', ref: 'f1' }] } },
      base
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const decision = r.draft.plan?.evidence?.[0]?.decision ?? '';
    expect(decision.length).toBeLessThanOrEqual(EVIDENCE_DECISION_MAX);
    expect(decision).not.toMatch(/instead of $/);
    expect(decision === full || decision.endsWith('…')).toBe(true);
    if (decision.endsWith('…')) {
      expect(decision.slice(0, -1)).not.toMatch(/\s$/);
    }

    const over = 'Specifics over hype in the hook and throughout the first line of body copy without inventing claims';
    const clipped = clipAtWordBoundary(over, 40);
    expect(clipped.endsWith('…')).toBe(true);
    expect(clipped.length).toBeLessThanOrEqual(41);
    expect(clipped).toBe('Specifics over hype in the hook and…');
  });

  it('a plan with no evidence must say its confidence is low (and defaults to low)', () => {
    expect(checkCreativeDraft({ ...ok, plan: { ...plan, confidence: 'high' } }, base).ok).toBe(false);
    expect(checkCreativeDraft({ ...ok, plan }, base)).toMatchObject({ ok: true, draft: { plan: { confidence: 'low' } } });
  });
  it('staged cells: stage 2 allowed, the primary platform must launch now', () => {
    const cells = [{ platform: 'meta', dailyBudget: 5 }, { platform: 'reddit', dailyBudget: 5, stage: 2 }];
    expect(checkCreativeDraft({ ...ok, plan: { ...plan, cells } }, base)).toMatchObject({ ok: true, draft: { plan: { cells } } });
    expect(checkCreativeDraft({ ...ok, plan: { ...plan, platform: 'reddit', cells } }, base).ok).toBe(false);
  });
});
