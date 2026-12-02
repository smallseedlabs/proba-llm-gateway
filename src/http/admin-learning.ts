/**
 * Admin learning endpoint: manual trigger for autonomous learning runs.
 * POST /v1/admin/learning/run - Start one learning run (requires admin auth).
 */

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { AdminAuth } from '../auth/admin-auth.js';
import type { Logger } from '../logger.js';
import type { LearningScheduler } from '../learning/scheduler.js';

export interface AdminLearningDeps {
  adminAuth?: AdminAuth;
  learningScheduler?: LearningScheduler;
  logger: Logger;
}

export async function registerAdminLearning(app: FastifyInstance, deps: AdminLearningDeps): Promise<void> {
  app.post('/v1/admin/learning/run', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!deps.adminAuth) {
      return reply.status(503).send({ error: 'admin_unavailable', message: 'Admin features not configured' });
    }

    const authHeader = request.headers.authorization;
    if (!authHeader) {
      return reply.status(401).send({ error: 'unauthorized', message: 'Authorization header required' });
    }

    try {
      await deps.adminAuth.authenticate({ authorization: authHeader });
      // If authentication succeeds, they are an admin (role is always 'admin')
    } catch {
      return reply.status(403).send({ error: 'forbidden', message: 'Admin access required' });
    }

    if (!deps.learningScheduler) {
      return reply.status(503).send({ error: 'learning_disabled', message: 'Learning scheduler not enabled' });
    }

    if (deps.learningScheduler.isRunning()) {
      return reply.status(409).send({ error: 'learning_in_progress', message: 'A learning run is already in progress' });
    }

    try {
      const runId = await deps.learningScheduler.triggerManual();
      deps.logger.info({ runId }, 'Manual learning run triggered');
      return reply.status(200).send({ runId, status: 'started' });
    } catch (err) {
      deps.logger.error({ err }, 'Manual learning run failed');
      return reply.status(500).send({ error: 'learning_failed', message: err instanceof Error ? err.message : 'Learning run failed' });
    }
  });
}
