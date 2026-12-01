import type { HubRunRequest } from '../types/run.js';

export const MAX_AUTONOMOUS_WAKES_PER_DAY = 8;
export const MAX_AUTONOMOUS_AI_COST_SHARE = 0.05;

export interface AutonomousCircuitCheckInput {
  goalKey: string;
  dayKey: string;
  externalWakesToday?: number;
  externalSpentUsd?: number;
  goalTotal?: number;
}

export type AutonomousCircuitDecision =
  | { allowed: true }
  | {
      allowed: false;
      code: 'autonomous_wake_limit_exceeded' | 'autonomous_ai_cost_cap_exceeded';
      reason: string;
    };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function positiveNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

function nonNegNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

export function extractAutonomousCircuitInputs(
  request: HubRunRequest,
  fallbackGoalTotal?: number
): {
  goalKey: string;
  goalTotal?: number;
  externalWakesToday?: number;
  externalSpentUsd?: number;
} {
  const payload = isRecord(request.command.payload) ? request.command.payload : undefined;
  const envelope = payload && isRecord(payload.remainingEnvelope) ? payload.remainingEnvelope : undefined;
  const card = payload && isRecord(payload.goalStateCard) ? payload.goalStateCard : undefined;

  const goalTotal =
    positiveNum(payload?.goalTotal) ??
    positiveNum(envelope?.goalTotal) ??
    positiveNum(card?.goalTotal) ??
    positiveNum(request.goalSpendCaps?.lifetimeCap) ??
    positiveNum(fallbackGoalTotal);

  const externalWakesToday =
    nonNegNum(payload?.autonomousWakesToday) ??
    nonNegNum(payload?.wakesToday) ??
    nonNegNum(card?.autonomousWakesToday);

  const externalSpentUsd =
    nonNegNum(payload?.autonomousSpentUsd) ??
    nonNegNum(payload?.aiSpentUsd) ??
    nonNegNum(card?.autonomousSpentUsd);

  const goalKey = request.goalId ?? `${request.workspaceId}:${request.threadId ?? request.stepId}`;
  return {
    goalKey,
    ...(goalTotal !== undefined ? { goalTotal } : {}),
    ...(externalWakesToday !== undefined ? { externalWakesToday } : {}),
    ...(externalSpentUsd !== undefined ? { externalSpentUsd } : {}),
  };
}

export class AutonomousCircuitBreaker {
  private readonly wakesByGoalDay = new Map<string, number>();
  private readonly spentByGoal = new Map<string, number>();

  constructor(
    private readonly maxWakesPerDay: number = MAX_AUTONOMOUS_WAKES_PER_DAY,
    private readonly maxAiCostShare: number = MAX_AUTONOMOUS_AI_COST_SHARE
  ) {}

  private wakeKey(goalKey: string, dayKey: string): string {
    return `${goalKey}::${dayKey}`;
  }

  getWakesToday(goalKey: string, dayKey: string): number {
    return this.wakesByGoalDay.get(this.wakeKey(goalKey, dayKey)) ?? 0;
  }

  getSpentUsd(goalKey: string): number {
    return this.spentByGoal.get(goalKey) ?? 0;
  }

  checkWake(input: AutonomousCircuitCheckInput): AutonomousCircuitDecision {
    const wakes = Math.max(this.getWakesToday(input.goalKey, input.dayKey), input.externalWakesToday ?? 0);
    if (wakes >= this.maxWakesPerDay) {
      return {
        allowed: false,
        code: 'autonomous_wake_limit_exceeded',
        reason: `Autonomous wake limit reached (${wakes}/${this.maxWakesPerDay} wakes today for goal ${input.goalKey}); pausing autonomous wakes until tomorrow.`,
      };
    }
    return this.canContinueCost(input.goalKey, input.goalTotal, input.externalSpentUsd);
  }

  canContinueCost(goalKey: string, goalTotal?: number, externalSpentUsd?: number): AutonomousCircuitDecision {
    if (typeof goalTotal === 'number' && Number.isFinite(goalTotal) && goalTotal > 0) {
      const spent = Math.max(this.getSpentUsd(goalKey), externalSpentUsd ?? 0);
      const maxCostUsd = Number((goalTotal * this.maxAiCostShare).toFixed(6));
      if (spent >= maxCostUsd) {
        return {
          allowed: false,
          code: 'autonomous_ai_cost_cap_exceeded',
          reason: `Autonomous AI cost (${spent.toFixed(4)} USD) reached the 5% cap (${maxCostUsd.toFixed(4)} USD of ${goalTotal.toFixed(2)} goalTotal); tripping circuit breaker.`,
        };
      }
    }
    return { allowed: true };
  }

  recordWake(goalKey: string, dayKey: string, externalWakesToday?: number): number {
    const base = Math.max(this.getWakesToday(goalKey, dayKey), externalWakesToday ?? 0);
    const next = base + 1;
    this.wakesByGoalDay.set(this.wakeKey(goalKey, dayKey), next);
    return next;
  }

  recordCost(goalKey: string, costUsd: number): number {
    const next = Number((this.getSpentUsd(goalKey) + Math.max(0, costUsd)).toFixed(6));
    this.spentByGoal.set(goalKey, next);
    return next;
  }
}

export const defaultAutonomousCircuitBreaker = new AutonomousCircuitBreaker();
