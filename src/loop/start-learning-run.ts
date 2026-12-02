/**
 * Start an autonomous learning run through the coordinator.
 * Creates a service-initiated run with stepType 'autonomous_learning'.
 */

import { randomUUID } from 'node:crypto';
import type { LoopCoordinator } from './coordinator.js';
import type { HubRunRequest } from '../types/run.js';
import type { LearningRunConstraints } from './learning-flow.js';
import type { LearningExamples } from '../learning/scheduler.js';
import type { LearningNeed } from '../learning/needs.js';
import type { GatewayServiceConfig } from '../types/config.js';

export async function startLearningRun(
  coordinator: LoopCoordinator,
  config: GatewayServiceConfig,
  examples: LearningExamples | undefined,
  needs: LearningNeed[]
): Promise<string> {
  const traceId = randomUUID();
  const stepId = `learning-${Date.now()}`;
  
  const constraints: LearningRunConstraints = {
    maxWebReads: config.learning.maxWebReads,
    maxSaves: config.learning.maxSaves,
    maxCostUsd: config.learning.maxCostUsd,
    allowedSourcePrefixes: config.learning.allowedSources,
    webReadsUsed: 0,
    savesUsed: 0,
  };

  const request: HubRunRequest = {
    traceId,
    workspaceId: config.admin.workspaceId,
    userId: '00000000-0000-4000-8000-000000000000',
    stepId,
    stepType: 'autonomous_learning',
    command: {
      kind: 'command',
      clientMsgId: randomUUID(),
      type: 'send_message',
      payload: {
        text: needs.length > 0 
          ? `Need-driven learning: ${needs.length} pending needs`
          : 'General learning sweep',
        learning: { examples, constraints, needs },
      },
      sentAt: new Date().toISOString(),
    },
    budget: {
      maxCostUsd: config.learning.maxCostUsd,
      maxIterations: 16,
      maxLlmCalls: 12,
      maxToolCalls: 24,
    },
  };

  const now = new Date();
  const caller: import('../ports/auth.js').VerifiedCaller = {
    issuer: 'proba-gateway',
    subject: 'learning-scheduler',
    jti: traceId,
    keyId: 'internal',
    expiresAt: new Date(now.getTime() + 3600_000),
  };

  const snapshot = await coordinator.start(request, caller);
  return snapshot.runId;
}
