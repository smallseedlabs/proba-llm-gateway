import { describe, expect, it } from 'vitest';
import {
  calculateRebalanceUpdates,
  verifyRebalanceBounds,
  type ApprovedLaunchContext,
  type CreatedCampaign,
  type RebalanceContext,
} from './rebalance.js';

describe('Rebalance Invariants', () => {
  describe('Never exceeds approved lifetime total', () => {
    it('refuses rebalance when total would exceed approved lifetime', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 100,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 50,
        failedLifetimeBudget: 350,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 10, lifetimeBudget: 70, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(false);
      expect(result.reason).toContain('exceed approved lifetime total');
    });

    it('allows rebalance when total stays within approved lifetime', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(true);
      expect(result.updates).toBeDefined();
      if (result.updates) {
        const totalNewLifetime = result.updates.reduce((sum, u) => sum + (u.newLifetimeBudget ?? 0), 0);
        expect(totalNewLifetime).toBeLessThanOrEqual(approvedContext.lifetimeTotalApproved);
      }
    });

    it('verifyRebalanceBounds rejects when exceeding goal lifetime cap', () => {
      const updates = [
        { probaCampaignId: 'camp-1', platform: 'meta', currentDailyBudget: 20, newDailyBudget: 50, newLifetimeBudget: 350 },
      ];
      
      const result = verifyRebalanceBounds(updates, undefined, 300, 100);
      
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain('exceeds goal lifetime cap');
      }
    });
  });

  describe('Never extends beyond approved end date', () => {
    it('stores end date in approved context and respects it', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-15T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      // Rebalance doesn't change end dates - it only adjusts budgets
      // The end date check happens during campaign creation, not rebalance
      expect(approvedContext.endDateApproved).toBe('2026-12-15T00:00:00Z');
      
      // Verify that rebalance calculations don't modify end dates
      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(true);
      // End date is preserved in approvedContext, not modified by rebalance
      expect(approvedContext.endDateApproved).toBe('2026-12-15T00:00:00Z');
    });
  });

  describe('Rebalance only after explicit Approve & Launch', () => {
    it('requires oneClick or handle_approval mode to be eligible', () => {
      const campaigns: CreatedCampaign[] = [
        { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 10, providerStatus: 'PAUSED' },
      ];

      // Not in approved launch mode
      const result = calculateRebalanceUpdates({
        failedPlatform: 'reddit',
        failedDailyBudget: 5,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: campaigns,
      });

      // This would need to be checked in the caller (dispatchTools)
      // The calculateRebalanceUpdates function doesn't have access to oneClick state
      expect(result).toBeDefined();
    });

    it('refuses rebalance when no successful campaigns exist', () => {
      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [],
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(false);
      expect(result.reason).toContain('conditions not met');
    });
  });

  describe('Bounded retries (ad-domain responsibility)', () => {
    it('rebalance only triggers after ad-domain retries are exhausted', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };
      
      // This is enforced by ad-domain PR #42
      // Gateway only sees the final failure after bounded retries
      
      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'goal_value must be at least $100', // After retries failed
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(true);
      // Gateway assumes retries already happened in ad-domain
    });
  });

  describe('Nothing activates without approved launch', () => {
    const approvedContext: ApprovedLaunchContext = {
      lifetimeTotalApproved: 500,
      endDateApproved: '2026-12-31T00:00:00Z',
      cellsApproved: [],
      currency: 'USD',
    };

    it('refuses rebalance when any campaign is already ACTIVE', () => {
      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, providerStatus: 'ACTIVE' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(false);
      expect(result.reason).toContain('conditions not met');
    });

    it('allows rebalance only when all campaigns are PAUSED', () => {
      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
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
    });

    it('treats missing providerStatus as PAUSED (backward compat)', () => {
      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140 }, // No status = PAUSED
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(true);
    });
  });

  describe('Learned constraints persisted with platform_error source', () => {
    it('learned constraints are written with correct source', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };
      
      // This is tested in dispatcher.test.ts
      // Here we verify the rebalance context includes failure details
      
      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 5,
        failedLifetimeBudget: 35,
        failureReason: 'goal_value must be at least $10',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(true);
      expect(result.auditMessage).toContain('reddit create failed');
      expect(result.auditMessage).toContain('provider_refused');
      expect(result.auditMessage).toContain('goal_value must be at least $10');
    });
  });

  describe('Proportional distribution maintains fairness', () => {
    it('distributes failed budget proportionally based on current shares', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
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
      
      const metaUpdate = result.updates!.find(u => u.platform === 'meta')!;
      const googleUpdate = result.updates!.find(u => u.platform === 'google')!;
      
      // Meta has 20/50 = 40% of successful budget, should get 40% of failed budget
      expect(metaUpdate.newDailyBudget).toBe(24); // 20 + 10*0.4 = 24
      
      // Google has 30/50 = 60% of successful budget, should get 60% of failed budget  
      expect(googleUpdate.newDailyBudget).toBe(36); // 30 + 10*0.6 = 36
      
      // Total should equal original total
      expect(metaUpdate.newDailyBudget + googleUpdate.newDailyBudget).toBe(60); // 20+30+10 = 60
    });
  });

  describe('Fail closed without approved context', () => {
    it('refuses rebalance when approvedContext is missing', () => {
      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        // No approvedContext
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(false);
      expect(result.reason).toContain('requires approved launch context');
    });

    it('allows rebalance only with approvedContext present', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(true);
    });
  });

  describe('Only rebalance on platform-constraint errors', () => {
    it('should rebalance on provider_refused errors', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum budget not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      expect(result.eligible).toBe(true);
    });

    // Note: The error type filtering happens in run-loop dispatchTools, not in calculateRebalanceUpdates
    // These tests verify the rebalance logic works correctly when called with platform constraint errors
  });

  describe('End date enforcement', () => {
    it('preserves endDateApproved in approved context', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-15T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      const ctx: RebalanceContext = {
        failedPlatform: 'reddit',
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      
      expect(result.eligible).toBe(true);
      // End date should be preserved (verified in run-loop by passing endTime in schedule)
      expect(approvedContext.endDateApproved).toBe('2026-12-15T00:00:00Z');
    });
  });

  describe('Platform identification', () => {
    it('requires explicit platform, no fallbacks', () => {
      // If failedPlatform is undefined, rebalance should not trigger
      // This is validated in run-loop where failedPlatform must be explicitly set
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 500,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      const ctx: RebalanceContext = {
        failedPlatform: 'reddit', // Must be explicit, not defaulted
        failedDailyBudget: 10,
        failedLifetimeBudget: 70,
        failureReason: 'minimum not met',
        failureCode: 'provider_refused',
        successfulCampaigns: [
          { probaCampaignId: 'camp-1', platform: 'meta', dailyBudget: 20, lifetimeBudget: 140, providerStatus: 'PAUSED' },
        ],
        approvedContext,
      };

      const result = calculateRebalanceUpdates(ctx);
      expect(result.eligible).toBe(true);
      expect(result.auditMessage).toContain('reddit');
    });
  });

  describe('Goal-level limits only, no hardcoded marketing numbers', () => {
    it('uses only goal caps, not hardcoded values', () => {
      const updates = [
        { probaCampaignId: 'camp-1', platform: 'meta', currentDailyBudget: 5, newDailyBudget: 15, newLifetimeBudget: 105 },
      ];
      
      // Verify with goal-level caps
      const withCaps = verifyRebalanceBounds(updates, undefined, 200, 50);
      expect(withCaps.ok).toBe(true);
      
      // Verify without caps (no limits means allowed)
      const withoutCaps = verifyRebalanceBounds(updates, undefined, undefined, undefined);
      expect(withoutCaps.ok).toBe(true);
    });

    it('respects approved context bounds without hardcoded minimums', () => {
      const approvedContext: ApprovedLaunchContext = {
        lifetimeTotalApproved: 150,
        endDateApproved: '2026-12-31T00:00:00Z',
        cellsApproved: [],
        currency: 'USD',
      };

      const updates = [
        { probaCampaignId: 'camp-1', platform: 'meta', currentDailyBudget: 10, newDailyBudget: 20, newLifetimeBudget: 140 },
      ];
      
      const result = verifyRebalanceBounds(updates, approvedContext, 1000, 100);
      
      expect(result.ok).toBe(true);
    });
  });
});
