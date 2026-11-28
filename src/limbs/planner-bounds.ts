import type { GoalSpendCaps } from './plan-fit.js';

/** @deprecated No product floor: any positive operator total is allowed. */
export const MIN_TEST_BUDGET = 0;
/** @deprecated Not a product floor. Cell dailies are the brain's, inside the goal total. */
export const MIN_CELL_DAILY_BUDGET = 0;

export interface PlannerBoundsClamp {
  field: string;
  requested: unknown;
  applied: unknown;
  reason: string;
}

export interface PlannerBoundsPlan {
  totalBudget: number;
  dailyBudget: number;
  currency: string;
  durationDays: number;
  platforms: string[];
  cells: number;
  objective: string;
  optimizationGoal: string;
  creativeFormat: string;
  countries: string[];
  clamps: PlannerBoundsClamp[];
}

export function evaluateCampaignPlan(raw: Record<string, unknown>, maxDailyCap = 500, spendCaps: GoalSpendCaps = {}):
  | { ok: true; plan: PlannerBoundsPlan }
  | { ok: false; code: string; message: string } {
  const requestedTotal = Number(raw.totalBudget);
  const currency = typeof raw.currency === 'string' ? raw.currency.toUpperCase() : 'USD';
  const durationDays = Math.min(30, Math.max(1, Math.round(Number(raw.durationDays ?? 7))));
  const platforms = Array.isArray(raw.platforms)
    ? raw.platforms.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];
  const countries = Array.isArray(raw.geolocations)
    ? raw.geolocations
        .filter((g): g is string => typeof g === 'string')
        .map((g) => g.trim().toUpperCase())
        .filter((g) => /^[A-Z]{2}$/.test(g))
    : [];

  if (countries.length === 0) {
    return { ok: false, code: 'missing_targeting', message: 'At least one ISO-2 country code is required.' };
  }
  if (platforms.length === 0) {
    return { ok: false, code: 'missing_platform', message: 'At least one platform is required.' };
  }
  const clamps: PlannerBoundsClamp[] = [];
  // Plan inside the per-goal caps Ads enforces at launch, so an accepted plan is one Ads will accept.
  let totalBudget = requestedTotal;
  if (spendCaps.lifetimeCap && Number.isFinite(totalBudget) && totalBudget > spendCaps.lifetimeCap) {
    clamps.push({ field: 'totalBudget', requested: totalBudget, applied: spendCaps.lifetimeCap, reason: `Clamped to the goal total cap (${spendCaps.lifetimeCap})` });
    totalBudget = spendCaps.lifetimeCap;
  }
  if (!Number.isFinite(totalBudget) || totalBudget <= 0) {
    return {
      ok: false,
      code: 'budget_below_minimum',
      message: 'Total budget must be a positive number (the operator lifetime total).',
    };
  }

  const effectivePlatforms = [...platforms];
  let cells = effectivePlatforms.length;
  if (typeof raw.requestedCells === 'number' && raw.requestedCells >= 1) {
    cells = Math.floor(raw.requestedCells);
  }

  const reqDaily =
    typeof raw.requestedDailyBudget === 'number' && raw.requestedDailyBudget > 0
      ? raw.requestedDailyBudget
      : Math.floor((totalBudget / durationDays) * 100) / 100;
  let dailyBudget = reqDaily;
  if (spendCaps.dailyCap && dailyBudget > spendCaps.dailyCap) {
    clamps.push({ field: 'dailyBudget', requested: dailyBudget, applied: spendCaps.dailyCap, reason: `Clamped to the goal daily cap (${spendCaps.dailyCap})` });
    dailyBudget = spendCaps.dailyCap;
  }
  if (dailyBudget * durationDays > totalBudget + 1e-9) {
    const fitted = Math.floor((totalBudget / durationDays) * 100) / 100;
    clamps.push({ field: 'dailyBudget', requested: dailyBudget, applied: fitted, reason: `dailyBudget x ${durationDays} days must fit the total (${totalBudget})` });
    dailyBudget = fitted;
  }
  if (dailyBudget > maxDailyCap) {
    clamps.push({
      field: 'dailyBudget',
      requested: dailyBudget,
      applied: maxDailyCap,
      reason: `Clamped to maxDailyCap (${maxDailyCap})`,
    });
    dailyBudget = maxDailyCap;
  }

  const hasPixel = Boolean(raw.hasPixel) && Boolean(raw.pixelVerified);
  const intent = typeof raw.goalIntent === 'string' ? raw.goalIntent : 'traffic';
  let objective = 'OUTCOME_TRAFFIC';
  let optimizationGoal = 'LINK_CLICKS';
  if (intent === 'awareness') {
    objective = 'OUTCOME_AWARENESS';
    optimizationGoal = 'IMPRESSIONS';
  } else if ((intent === 'sales' || intent === 'leads') && hasPixel) {
    objective = intent === 'sales' ? 'OUTCOME_SALES' : 'OUTCOME_LEADS';
    optimizationGoal = 'OFFSITE_CONVERSIONS';
  }

  return {
    ok: true,
    plan: {
      totalBudget,
      dailyBudget,
      currency,
      durationDays,
      platforms: effectivePlatforms,
      cells,
      objective,
      optimizationGoal,
      creativeFormat: typeof raw.creativeFormat === 'string' ? raw.creativeFormat : 'IMAGE',
      countries,
      clamps,
    },
  };
}

export function validateAgainstPlannerBounds(
  args: Record<string, unknown>,
  plan: PlannerBoundsPlan,
  priorDailyBudgetSum = 0
): { ok: true } | { ok: false; code: 'planner_bounds_exceeded'; message: string } {
  if (typeof args.dailyBudget === 'number') {
    if (args.dailyBudget > plan.dailyBudget) {
      return {
        ok: false,
        code: 'planner_bounds_exceeded',
        message: `dailyBudget ${args.dailyBudget} exceeds planner bound ${plan.dailyBudget}`,
      };
    }
    if (priorDailyBudgetSum + args.dailyBudget > plan.dailyBudget + 0.01) {
      return {
        ok: false,
        code: 'planner_bounds_exceeded',
        message: `cumulative cell dailyBudget (${Number((priorDailyBudgetSum + args.dailyBudget).toFixed(2))}) exceeds planner daily cap ${plan.dailyBudget}`,
      };
    }
  }
  if (typeof args.platform === 'string' && !plan.platforms.includes(args.platform)) {
    return {
      ok: false,
      code: 'planner_bounds_exceeded',
      message: `platform ${args.platform} is not in planner platforms [${plan.platforms.join(', ')}]`,
    };
  }
  if (typeof args.objective === 'string' && args.objective !== plan.objective) {
    return {
      ok: false,
      code: 'planner_bounds_exceeded',
      message: `objective ${args.objective} does not match planner objective ${plan.objective}`,
    };
  }
  return { ok: true };
}
