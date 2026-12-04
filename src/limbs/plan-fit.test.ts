import { describe, expect, it } from 'vitest';
import { checkCreativeDraft } from './creative-draft.js';
import { checkPlan, DEFAULT_PLAN_RULES } from './plan-sections.js';
import { spendCapsBriefText, spendCapsFromEnv } from './plan-fit.js';
import { evaluateCampaignPlan } from './planner-bounds.js';
import { CatalogPolicyEngine } from './policy.js';

// Generic: the same rules apply to any destination (a product page, a landing page or a social post URL).
const caps = { dailyCap: 5, lifetimeCap: 35 };
const capped = { ...DEFAULT_PLAN_RULES, spendCaps: caps };

describe('plan fit: measurement (any untracked destination)', () => {
  it.each(['landing_page_views', 'signups', 'conversions'])('refuses %s without verified conversion tracking', (metric) => {
    const r = checkPlan({ platform: 'meta', successMetric: metric }, DEFAULT_PLAN_RULES);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toMatch(/choose clicks, ctr, cpc/);
  });
  it.each(['clicks', 'ctr', 'cpc'])('allows %s without tracking', (metric) => {
    expect(checkPlan({ platform: 'meta', successMetric: metric }, DEFAULT_PLAN_RULES).ok).toBe(true);
  });
  it('allows a tracked metric only when tracking is verified', () => {
    expect(checkPlan({ platform: 'meta', successMetric: 'landing_page_views' }, { ...DEFAULT_PLAN_RULES, conversionTrackingVerified: true }).ok).toBe(true);
  });
});

describe('plan fit: spend caps Ads enforces at launch', () => {
  it('requires a daily budget when caps are configured', () => {
    expect(checkPlan({ platform: 'meta', successMetric: 'clicks' }, capped)).toMatchObject({ ok: false });
  });
  it('refuses a daily budget above the daily cap', () => {
    const r = checkPlan({ platform: 'meta', successMetric: 'clicks', dailyBudget: 10, durationDays: 3 }, capped);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toMatch(/daily cap 5/);
  });
  it('refuses a total above the lifetime cap and says how to fit', () => {
    const r = checkPlan({ platform: 'meta', successMetric: 'clicks', dailyBudget: 5, durationDays: 8 }, capped);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toMatch(/durationDays <= 7/);
  });
  it('counts the Ads default run length when no duration is given', () => {
    expect(checkPlan({ platform: 'meta', successMetric: 'clicks', dailyBudget: 5 }, capped).ok).toBe(true); // 5 x 7 = 35
    expect(checkPlan({ platform: 'meta', successMetric: 'clicks', dailyBudget: 5 }, { ...capped, spendCaps: { dailyCap: 5, lifetimeCap: 15 } }).ok).toBe(false);
  });
  it('accepts a plan inside both caps and keeps its daily budget', () => {
    expect(checkPlan({ platform: 'meta', successMetric: 'clicks', dailyBudget: 5, durationDays: 7 }, capped)).toMatchObject({ ok: true, plan: { dailyBudget: 5, durationDays: 7 } });
  });
  it('reads the caps from the same env names Ads uses', () => {
    expect(spendCapsFromEnv({ ADS_GOAL_DAILY_CAP: '5', ADS_GOAL_LIFETIME_CAP: '35' })).toEqual(caps);
    expect(spendCapsFromEnv({})).toEqual({});
  });
  it('tells the brain the caps and the measurable metrics up front', () => {
    const text = spendCapsBriefText(caps, false);
    expect(text).toMatch(/at most 5 per day and at most 35 in total/);
    expect(text).toMatch(/clicks, ctr, cpc/);
  });
});

describe('ads.plan stays inside the caps', () => {
  it('clamps total and daily to the caps instead of producing a plan Ads refuses', () => {
    const r = evaluateCampaignPlan({ totalBudget: 70, durationDays: 7, platforms: ['meta'], geolocations: ['GB'], currency: 'GBP' }, 500, caps);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.plan.totalBudget).toBe(35);
      expect(r.plan.dailyBudget).toBeLessThanOrEqual(5);
      expect(r.plan.dailyBudget * r.plan.durationDays).toBeLessThanOrEqual(35);
    }
  });
  it('a total below the old invented £15 minimum is still planned', () => {
    expect(evaluateCampaignPlan({ totalBudget: 15, durationDays: 5, platforms: ['meta'], geolocations: ['GB'] }, 500, { dailyCap: 5, lifetimeCap: 15 }).ok).toBe(true);
    expect(evaluateCampaignPlan({ totalBudget: 10, durationDays: 5, platforms: ['meta'], geolocations: ['GB'] }).ok).toBe(true);
  });
  it('keeps every requested platform; it does not drop one for a 5/day floor', () => {
    const two = evaluateCampaignPlan({ totalBudget: 70, durationDays: 7, platforms: ['meta', 'reddit'], geolocations: ['GB'], currency: 'GBP' });
    expect(two.ok && two.plan.platforms).toEqual(['meta', 'reddit']);
    const also = evaluateCampaignPlan({ totalBudget: 35, durationDays: 7, platforms: ['meta', 'reddit'], geolocations: ['GB'], currency: 'GBP' });
    expect(also.ok && also.plan.platforms).toEqual(['meta', 'reddit']);
    expect(also.ok && also.plan.cells).toBe(2);
  });
});

describe('creative rationale matches the image actually sent', () => {
  const research = { artifactId: '00000000-0000-4000-8000-000000000001', version: 1, findingIds: ['f1'], imageUrls: ['https://cdn.example.com/cover.jpg'] };
  const base = { userLandingPageUrl: 'https://example.com/post/1', research };
  const draft = { headline: 'Watch the new video', body: 'A day in the city.' };
  it('refuses a rationale that promises a generated image while a landing-page image is sent', () => {
    const r = checkCreativeDraft(
      { ...draft, imageUrl: 'https://cdn.example.com/cover.jpg', imageDecision: { choice: 'page_image', reason: 'The page cover shows the city.' }, rationale: 'The page image was rejected, so I will generate a matching vertical cover instead.' },
      base
    );
    expect(r).toMatchObject({ ok: false, code: 'creative_invalid' });
    if (!r.ok) expect(r.reason).toMatch(/cdn\.example\.com\/cover\.jpg/);
  });
  it('accepts the promise when the image really is generated', () => {
    const r = checkCreativeDraft(
      { ...draft, imageUrl: 'https://v3.fal.media/files/x.png', imageDecision: { choice: 'generated', reason: 'No page image showed the city at night.' }, rationale: 'I will generate a vertical cover and use it.' },
      base
    );
    expect(r).toMatchObject({ ok: true, draft: { imageSource: 'generated' } });
  });
  it('labels a landing-page image so the card can name it', () => {
    expect(
      checkCreativeDraft(
        { ...draft, imageUrl: 'https://cdn.example.com/cover.jpg', imageDecision: { choice: 'page_image', reason: 'The page cover shows the city.' }, rationale: 'Uses the post image from the page.' },
        base
      )
    ).toMatchObject({ ok: true, draft: { imageUrl: 'https://cdn.example.com/cover.jpg', imageSource: 'landing_page', imageDecision: { choice: 'page_image' } } });
  });
});

describe('policy wiring', () => {
  it('creative.draft_post applies the plan rules from the run context', () => {
    const policy = new CatalogPolicyEngine();
    const d = policy.evaluate(
      'creative.draft_post',
      { headline: 'Watch the new video', body: 'A day in the city.', plan: { platform: 'meta', successMetric: 'clicks', dailyBudget: 10 } },
      {
        workspaceId: 'w',
        userId: 'u',
        userSuppliedInput: { landingPageUrl: 'https://example.com/post/1' },
        acceptedResearch: { artifactId: '00000000-0000-4000-8000-000000000001', version: 1, findingIds: ['f1'] },
        planRules: capped,
      }
    );
    expect(d).toMatchObject({ allowed: false, code: 'creative_invalid' });
  });
});
