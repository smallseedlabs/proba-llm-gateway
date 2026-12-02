import { describe, expect, it } from 'vitest';
import {
  calculateRebalanceUpdates,
  isRebalanceEligible,
  verifyRebalanceBounds,
  type ApprovedLaunchContext,
  type CreatedCampaign,
  type RebalanceContext,
} from './rebalance.js';

describe('isRebalanceEligible', () => {
  const successfulCampaigns: CreatedCampaign[] = [
    { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 10, providerStatus: 'PAUSED' },
  ];

  it('returns true when all conditions are met in oneClick mode', () => {
    expect(isRebalanceEligible('reddit', 5, successfulCampaigns, true, false)).toBe(true);
  });

  it('returns true when all conditions are met in handle_approval mode', () => {
    expect(isRebalanceEligible('reddit', 5, successfulCampaigns, false, true)).toBe(true);
  });

  it('returns false when not in approved launch mode', () => {
    expect(isRebalanceEligible('reddit', 5, successfulCampaigns, false, false)).toBe(false);
  });

  it('returns false when failed budget is zero or undefined', () => {
    expect(isRebalanceEligible('reddit', 0, successfulCampaigns, true, false)).toBe(false);
    expect(isRebalanceEligible('reddit', undefined, successfulCampaigns, true, false)).toBe(false);
  });

  it('returns false when no successful campaigns exist', () => {
    expect(isRebalanceEligible('reddit', 5, [], true, false)).toBe(false);
  });

  it('returns false when any successful campaign is not PAUSED', () => {
    const activeCampaigns: CreatedCampaign[] = [
      { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 10, providerStatus: 'ACTIVE' },
    ];
    expect(isRebalanceEligible('reddit', 5, activeCampaigns, true, false)).toBe(false);
  });
});

describe('calculateRebalanceUpdates', () => {
  const approvedContext: ApprovedLaunchContext = {
    lifetimeTotalApproved: 500,
    endDateApproved: '2026-12-31T00:00:00Z',
    cellsApproved: [],
    currency: 'USD',
  };

  it('distributes failed budget proportionally to successful campaigns', () => {
    const ctx: RebalanceContext = {
      failedPlatform: 'reddit',
      failedDailyBudget: 10,
      failedLifetimeBudget: 70,
      failureReason: 'minimum budget not met',
      failureCode: 'provider_refused',
      successfulCampaigns: [
        { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        { probaCampaignId: 'camp-2', platform: 'google', dailyBudget: 30, lifetimeBudget: 210, providerStatus: 'PAUSED' },
      ],
      approvedContext,
    };

    const result = calculateRebalanceUpdates(ctx);

    expect(result.eligible).toBe(true);
    expect(result.updates).toHaveLength(2);
    
    // Meta should get 40% of the failed budget (20/50)
    const metaUpdate = result.updates!.find(u => u.platform === 'meta')!;
    expect(metaUpdate.currentDailyBudget).toBe(20);
    expect(metaUpdate.newDailyBudget).toBe(24); // 20 + 10*0.4
    expect(metaUpdate.newLifetimeBudget).toBe(168); // 140 + 70*0.4
    
    // Google should get 60% of the failed budget (30/50)
    const googleUpdate = result.updates!.find(u => u.platform === 'google')!;
    expect(googleUpdate.currentDailyBudget).toBe(30);
    expect(googleUpdate.newDailyBudget).toBe(36); // 30 + 10*0.6
    expect(googleUpdate.newLifetimeBudget).toBe(252); // 210 + 70*0.6
  });

  it('refuses rebalance when total would exceed approved bounds', () => {
    const ctx: RebalanceContext = {
      failedPlatform: 'reddit',
      failedDailyBudget: 100,
      failedLifetimeBudget: 700,
      failureReason: 'minimum budget not met',
      failureCode: 'provider_refused',
      successfulCampaigns: [
        { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
      ],
      approvedContext: {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      },
    };

    const result = calculateRebalanceUpdates(ctx);

    expect(result.eligible).toBe(false);
    expect(result.reason).toContain('exceed approved lifetime total');
  });

  it('includes audit message when rebalance is eligible', () => {
    const ctx: RebalanceContext = {
      failedPlatform: 'reddit',
      failedDailyBudget: 10,
      failureReason: 'minimum budget not met',
      failureCode: 'provider_refused',
      successfulCampaigns: [
        { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, providerStatus: 'PAUSED' },
      ],
      approvedContext,
    };

    const result = calculateRebalanceUpdates(ctx);

    expect(result.eligible).toBe(true);
    expect(result.auditMessage).toContain('Auto-rebalanced after reddit create failed');
    expect(result.auditMessage).toContain('provider_refused');
    expect(result.auditMessage).toContain('minimum budget not met');
  });
});

describe('verifyRebalanceBounds', () => {
  const updates = [
    { probaCampaignId: 'camp-1', platform: 'meta', currentDailyBudget: 20, newDailyBudget: 25, newLifetimeBudget: 175 },
    { probaCampaignId: 'camp-2', platform: 'google', currentDailyBudget: 30, newDailyBudget: 35, newLifetimeBudget: 245 },
  ];

  it('passes when within all caps', () => {
    const result = verifyRebalanceBounds(updates, undefined, 1000, 100);
    expect(result.ok).toBe(true);
  });

  it('fails when daily total exceeds goal daily cap', () => {
    const result = verifyRebalanceBounds(updates, undefined, 1000, 50);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('exceeds goal daily cap');
    }
  });

  it('fails when lifetime total exceeds goal lifetime cap', () => {
    const result = verifyRebalanceBounds(updates, undefined, 400, 100);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('exceeds goal lifetime cap');
    }
  });

  it('fails when lifetime total exceeds approved context total', () => {
    const approvedContext = {
      lifetimeTotalApproved: 400,
      endDateApproved: '2026-12-31T00:00:00Z',
      cellsApproved: [],
      currency: 'USD',
    };
    const result = verifyRebalanceBounds(updates, approvedContext, 1000, 100);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('exceeds approved total');
    }
  });
});
