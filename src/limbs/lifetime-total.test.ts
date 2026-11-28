import { describe, expect, it } from 'vitest';
import { mergeSpendCaps, spendCapsBriefText } from './plan-fit.js';
import { checkPlan, DEFAULT_PLAN_RULES, platformMinDaily } from './plan-sections.js';
import { evaluateCampaignPlan } from './planner-bounds.js';

describe('operator budget is the lifetime total', () => {
  it('tightens the workspace lifetime cap to the operator total and derives a daily cap no higher than that total', () => {
    const caps = mergeSpendCaps({ dailyCap: 10, lifetimeCap: 70 }, { lifetimeCap: 10, dailyCap: 1.42 });
    expect(caps).toEqual({ dailyCap: 1.42, lifetimeCap: 10 });
  });

  it('a 7-day plan whose cells would spend more than a £10 total is refused', () => {
    const caps = mergeSpendCaps({ dailyCap: 10, lifetimeCap: 70 }, { lifetimeCap: 10, dailyCap: 1.42 });
    const over = checkPlan(
      { platform: 'meta', successMetric: 'clicks', durationDays: 7, dailyBudget: 5, cells: [{ platform: 'meta', dailyBudget: 5 }] },
      { ...DEFAULT_PLAN_RULES, spendCaps: caps }
    );
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.reason).toMatch(/daily cap 1.42|total cap 10/);
  });

  it('a £10 total can fund 2 days of Meta clicks at the £3.72 floor, but not 7 days of Reddit at £5/day', () => {
    const caps = mergeSpendCaps({ lifetimeCap: 70 }, { lifetimeCap: 10, dailyCap: 5 });
    const ok = checkPlan(
      { platform: 'meta', successMetric: 'clicks', durationDays: 2, dailyBudget: 3.72, cells: [{ platform: 'meta', dailyBudget: 3.72 }], confidence: 'low' },
      { ...DEFAULT_PLAN_RULES, spendCaps: caps }
    );
    expect(ok.ok).toBe(true);
    const reddit = checkPlan(
      { platform: 'reddit', successMetric: 'clicks', durationDays: 7, dailyBudget: 5, cells: [{ platform: 'reddit', dailyBudget: 5 }], confidence: 'low' },
      { ...DEFAULT_PLAN_RULES, spendCaps: caps }
    );
    expect(reddit.ok).toBe(false);
    expect(platformMinDaily('reddit', 'clicks')).toBe(5);
    expect(platformMinDaily('meta', 'clicks')).toBe(3.72);
  });

  it('the brief says the operator budget is the lifetime total', () => {
    expect(spendCapsBriefText({ lifetimeCap: 10, dailyCap: 1.42 }, false)).toMatch(/LIFETIME TOTAL/);
  });

  it('evaluateCampaignPlan allows a £10 total and a 2-day run (does not force 3 days or a £15 minimum)', () => {
    const result = evaluateCampaignPlan(
      { totalBudget: 10, durationDays: 2, platforms: ['meta'], geolocations: ['GB'] },
      500,
      { lifetimeCap: 10, dailyCap: 5 }
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.totalBudget).toBe(10);
      expect(result.plan.durationDays).toBe(2);
      expect(result.plan.dailyBudget * result.plan.durationDays).toBeLessThanOrEqual(10 + 1e-9);
    }
  });
});
