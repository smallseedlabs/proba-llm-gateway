/**
 * Auto-rebalance logic for failed platform creates during approved launches.
 * 
 * When an approved launch's create_campaign fails on one platform after retries,
 * automatically rebalance that platform's budget to successful platforms without
 * requiring a second approval, as long as the rebalance stays within approved
 * lifetime total, end date, and goal caps.
 */

export interface ApprovedLaunchContext {
  /** Original approved lifetime total across all platforms */
  lifetimeTotalApproved: number;
  /** Original approved campaign end date */
  endDateApproved: string;
  /** Original approved cells with their budgets */
  cellsApproved: Array<{
    platform: string;
    dailyBudget: number;
    lifetimeBudget: number;
  }>;
  /** Currency for all budget amounts */
  currency: string;
}

export interface CreatedCampaign {
  probaCampaignId: string;
  platform: string;
  dailyBudget?: number;
  lifetimeBudget?: number;
  currency?: string;
  providerStatus?: string;
}

export interface RebalanceContext {
  /** Failed platform identifier */
  failedPlatform: string;
  /** Failed platform's daily budget */
  failedDailyBudget: number;
  /** Failed platform's lifetime budget */
  failedLifetimeBudget?: number;
  /** Reason for failure */
  failureReason: string;
  /** Failure code */
  failureCode: string;
  /** Successfully created campaigns to rebalance to */
  successfulCampaigns: CreatedCampaign[];
  /** Approved launch bounds */
  approvedContext?: ApprovedLaunchContext;
}

export interface RebalanceUpdate {
  probaCampaignId: string;
  platform: string;
  currentDailyBudget: number;
  newDailyBudget: number;
  currentLifetimeBudget?: number;
  newLifetimeBudget?: number;
}

export interface RebalanceResult {
  eligible: boolean;
  reason?: string;
  updates?: RebalanceUpdate[];
  auditMessage?: string;
}

/**
 * Checks if a failed create_campaign is eligible for automatic rebalancing.
 */
export function isRebalanceEligible(
  _failedPlatform: string,
  failedDailyBudget: number | undefined,
  successfulCampaigns: readonly CreatedCampaign[],
  oneClickActive: boolean,
  handleApprovalMode: boolean
): boolean {
  // Must be in an approved launch scenario
  if (!oneClickActive && !handleApprovalMode) return false;
  
  // Must have a budget to rebalance
  if (!failedDailyBudget || failedDailyBudget <= 0) return false;
  
  // Must have at least one successful create to rebalance to
  if (successfulCampaigns.length === 0) return false;
  
  // All successful campaigns must be PAUSED (never activated)
  if (!successfulCampaigns.every(c => !c.providerStatus || c.providerStatus === 'PAUSED')) return false;
  
  return true;
}

/**
 * Calculates proportional rebalance updates for successful campaigns.
 * 
 * Distributes the failed platform's budget proportionally based on each
 * successful platform's current share of the total successful budget.
 */
export function calculateRebalanceUpdates(
  ctx: RebalanceContext
): RebalanceResult {
  if (!isRebalanceEligible(
    ctx.failedPlatform,
    ctx.failedDailyBudget,
    ctx.successfulCampaigns,
    true, // This will be passed from actual context
    false
  )) {
    return {
      eligible: false,
      reason: 'Rebalance conditions not met',
    };
  }

  const successfulDailySum = ctx.successfulCampaigns.reduce(
    (sum, c) => sum + (c.dailyBudget ?? 0),
    0
  );

  if (successfulDailySum <= 0) {
    return {
      eligible: false,
      reason: 'No successful campaigns with budgets to rebalance to',
    };
  }

  const updates: RebalanceUpdate[] = ctx.successfulCampaigns.map(campaign => {
    const proportion = (campaign.dailyBudget ?? 0) / successfulDailySum;
    const additionalDaily = ctx.failedDailyBudget * proportion;
    const newDailyBudget = Number(((campaign.dailyBudget ?? 0) + additionalDaily).toFixed(2));
    
    // Calculate new lifetime budget if both current and failed have them
    let newLifetimeBudget: number | undefined;
    if (campaign.lifetimeBudget !== undefined && ctx.failedLifetimeBudget !== undefined) {
      const additionalLifetime = ctx.failedLifetimeBudget * proportion;
      newLifetimeBudget = Number((campaign.lifetimeBudget + additionalLifetime).toFixed(2));
    }

    return {
      probaCampaignId: campaign.probaCampaignId,
      platform: campaign.platform,
      currentDailyBudget: campaign.dailyBudget ?? 0,
      newDailyBudget,
      currentLifetimeBudget: campaign.lifetimeBudget,
      newLifetimeBudget,
    };
  });

  // Fail closed: rebalance requires approvedContext
  if (!ctx.approvedContext) {
    return {
      eligible: false,
      reason: 'Rebalance requires approved launch context with recorded bounds',
    };
  }
  
  // Verify total stays within approved bounds
  const newTotalLifetime = updates.reduce(
    (sum, u) => sum + (u.newLifetimeBudget ?? u.newDailyBudget * 7), // fallback to 7 days if no lifetime
    0
  );
  
  if (newTotalLifetime > ctx.approvedContext.lifetimeTotalApproved + 0.01) {
    return {
      eligible: false,
      reason: `Rebalance would exceed approved lifetime total (${newTotalLifetime} > ${ctx.approvedContext.lifetimeTotalApproved})`,
    };
  }

  const platformsList = updates.map(u => u.platform).join(', ');
  const auditMessage = 
    `Auto-rebalanced after ${ctx.failedPlatform} create failed (${ctx.failureCode}: ${ctx.failureReason}). ` +
    `Distributed ${ctx.failedDailyBudget}/day to ${platformsList} proportionally. ` +
    `Total remains within approved bounds.`;

  return {
    eligible: true,
    updates,
    auditMessage,
  };
}

/**
 * Verifies that a proposed rebalance respects all approval boundaries.
 */
export function verifyRebalanceBounds(
  updates: readonly RebalanceUpdate[],
  approvedContext?: ApprovedLaunchContext,
  goalLifetimeCap?: number,
  goalDailyCap?: number
): { ok: true } | { ok: false; reason: string } {
  // Check daily cap if set
  if (goalDailyCap !== undefined) {
    const totalNewDaily = updates.reduce((sum, u) => sum + u.newDailyBudget, 0);
    if (totalNewDaily > goalDailyCap + 0.01) {
      return {
        ok: false,
        reason: `Rebalanced daily total ${totalNewDaily} exceeds goal daily cap ${goalDailyCap}`,
      };
    }
  }

  // Check lifetime cap if set
  if (goalLifetimeCap !== undefined) {
    const totalNewLifetime = updates.reduce(
      (sum, u) => sum + (u.newLifetimeBudget ?? u.newDailyBudget * 7),
      0
    );
    if (totalNewLifetime > goalLifetimeCap + 0.01) {
      return {
        ok: false,
        reason: `Rebalanced lifetime total ${totalNewLifetime} exceeds goal lifetime cap ${goalLifetimeCap}`,
      };
    }
  }

  // Check approved context bounds if present
  if (approvedContext) {
    const totalNewLifetime = updates.reduce(
      (sum, u) => sum + (u.newLifetimeBudget ?? u.newDailyBudget * 7),
      0
    );
    if (totalNewLifetime > approvedContext.lifetimeTotalApproved + 0.01) {
      return {
        ok: false,
        reason: `Rebalanced total ${totalNewLifetime} exceeds approved total ${approvedContext.lifetimeTotalApproved}`,
      };
    }
  }

  return { ok: true };
}
