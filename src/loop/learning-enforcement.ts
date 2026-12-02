/**
 * Learning run constraint enforcement. Applied only when stepType is 'autonomous_learning'.
 * Enforces: verb allowlist, source allowlist, web read budget, save budget.
 */

import { checkLearningVerbAllowed, checkSourceAllowed, checkLearningBudget, updateLearningConstraints, type LearningRunConstraints } from './learning-flow.js';
import { ToolRefusedError } from '../errors.js';

export function enforceLearningVerb(verbName: string): void {
  if (!checkLearningVerbAllowed(verbName)) {
    throw new ToolRefusedError(
      `${verbName} is not allowed in learning runs. Learning runs can only use read-only tools and creative.save_learning.`
    );
  }
}

export function enforceLearningSource(url: string, constraints: LearningRunConstraints): void {
  if (!checkSourceAllowed(url, constraints.allowedSourcePrefixes)) {
    throw new ToolRefusedError(
      `URL ${url} is not on the learning source allowlist. Only platform documentation and approved industry sources are allowed.`
    );
  }
}

export function enforceLearningBudget(verbName: string, constraints: LearningRunConstraints): void {
  const check = checkLearningBudget(constraints, verbName);
  if (!check.allowed) {
    throw new ToolRefusedError(check.reason);
  }
}

export function updateLearningBudget(constraints: LearningRunConstraints, verbName: string): LearningRunConstraints {
  return updateLearningConstraints(constraints, verbName);
}
