/**
 * Limb execution port. The LLM never implements this.
 *
 * Runtime executors that are not test doubles MUST fail closed when no
 * domain adapter is configured. Returning a successful result without
 * performing the real side effect is forbidden.
 */

import type { VerbDefinition } from '../types/limbs.js';
import type { GoalSpendCaps } from '../limbs/plan-fit.js';
import type { ApprovalDecision } from './approval.js';
import type { LearnedConstraint } from './ads.js';

export interface LimbCall {
  callId: string;
  verb: VerbDefinition;
  args: Record<string, unknown>;
  /** Required for side-effecting verbs; retries reuse it and never re-execute on completed/ambiguous. */
  idempotencyKey: string;
}

export interface LimbExecutionContext {
  workspaceId: string;
  userId: string;
  goalId?: string;
  threadId?: string;
  stepType?: string;
  traceId: string;
  signal: AbortSignal;
  approval: ApprovalDecision;
  /** Durable domain state for this run (page URL, Proba campaign ids). */
  domainState: Record<string, unknown>;
  /** Per-goal spend caps from the Hub run request (tightened against env defaults by dispatcher). */
  goalSpendCaps?: GoalSpendCaps;
}

export type LimbResult =
  | { ok: true; data: unknown; learnedConstraints?: LearnedConstraint[] }
  | { ok: false; code: string; message: string; details?: Record<string, unknown>; learnedConstraints?: LearnedConstraint[] };

export interface LimbExecutor {
  readonly name: string;
  execute(call: LimbCall, ctx: LimbExecutionContext): Promise<LimbResult>;
}
