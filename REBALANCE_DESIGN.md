# Auto-Rebalance Design

## Goal
When an approved launch's create_campaign fails on one platform after retries, automatically rebalance that platform's remaining budget to successful platforms WITHOUT requiring a second approval.

## Trigger Conditions
1. In an approved launch scenario (oneClick active OR handle_approval with Approve & Launch)
2. ads.create_campaign fails after ad-domain's bounded retries
3. At least one other platform's create succeeded in this run
4. The failed platform had a budget allocation (from plan cells)

## Rebalance Logic
1. **Identify failed platform**: Extract platform from failed create_campaign args
2. **Identify failed budget**: Get dailyBudget and lifetimeBudget from failed create args
3. **Find successful platforms**: Look at createdCampaigns in domainState
4. **Calculate proportional distribution**:
   - Sum of successful platforms' daily budgets
   - For each successful platform: `newDaily = currentDaily + (failedDaily * currentDaily / totalSuccessfulDaily)`
5. **Verify bounds**:
   - New lifetime total ≤ original approved lifetime total
   - Campaign end dates unchanged
   - Goal caps respected

## Approval Hash Binding
Current approval flow:
- Hub approves based on argsHash of the create_campaign call
- Each subsequent update_campaign normally requires new approval

Rebalance adjustment:
- Store "approvedLaunchContext" in domainState when oneClick is active
  - lifetimeTotalApproved: number
  - endDateApproved: string
  - cellsApproved: Array<{platform, dailyBudget, lifetimeBudget}>
- Rebalance updates are exempt from approval IF:
  - Sum of all lifetimeBudgets ≤ lifetimeTotalApproved
  - endDate unchanged
  - goalLifetimeCap/goalDailyCap respected
  - Only adjusting budgets of already-created campaigns

## Execution
1. After create_campaign fails in dispatchTools:
   - Check if rebalance is eligible
   - Calculate rebalance amounts
   - For each successful platform:
     - Call ads.update_campaign with new dailyBudget and lifetimeBudget
     - Use special "rebalance" mode that bypasses normal approval
2. Audit each rebalance attempt:
   - Original allocation
   - Failed platform and reason
   - Rebalance calculation
   - Update results
3. Surface plain-language message to user:
   - "{Platform} creation failed after retries: {reason}"
   - "Automatically rebalanced {amount} to {other platforms}"
   - "Total remains {originalTotal} within approved bounds"

## Invariants (with tests)
1. Never exceeds approved lifetime total
2. Never extends beyond approved end date
3. Rebalance only after explicit Approve & Launch (not before)
4. Bounded retries in ad-domain (already implemented)
5. Nothing activates without approved launch (campaigns stay PAUSED)
6. Learned constraints persisted with source platform_error (already implemented)

## Implementation Phases
### Phase 1 (Current)
- ✅ Pass through learnedConstraints/details
- ✅ Persist learned constraints to memory

### Phase 2 (Next)
- Detect failed creates in approved launch
- Store approvedLaunchContext in domainState
- Calculate rebalance amounts
- Execute update_campaign for rebalance
- Audit rebalance attempts

### Phase 3
- Adjust approval hash binding for rebalances
- Comprehensive tests for all invariants
- Error handling and edge cases
