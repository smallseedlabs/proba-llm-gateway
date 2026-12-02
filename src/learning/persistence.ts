/**
 * Learning state persistence: needs, daily stats, lastRunAt.
 * Stored in runStoreDir if configured, otherwise in-memory.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LearningNeed, DailyLearningStats } from './needs.js';
import type { Logger } from '../logger.js';

export interface LearningState {
  lastRunAt: string | null;
  runningRunId: string | null;
  needs: LearningNeed[];
  dailyStats: DailyLearningStats[];
}

export class LearningStatePersistence {
  private readonly filePath: string | null;
  private inMemoryState: LearningState | null = null;

  constructor(runStoreDir: string, private readonly logger: Logger) {
    if (runStoreDir && runStoreDir.trim()) {
      this.filePath = join(runStoreDir, 'learning-state.json');
    } else {
      this.filePath = null;
      this.logger.info('Learning state will be in-memory only (runStoreDir not configured)');
    }
  }

  read(): LearningState {
    if (!this.filePath) {
      return this.inMemoryState ?? { lastRunAt: null, runningRunId: null, needs: [], dailyStats: [] };
    }
    
    try {
      const raw = readFileSync(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      return {
        lastRunAt: typeof data.lastRunAt === 'string' ? data.lastRunAt : null,
        runningRunId: typeof data.runningRunId === 'string' ? data.runningRunId : null,
        needs: Array.isArray(data.needs) ? data.needs : [],
        dailyStats: Array.isArray(data.dailyStats) ? data.dailyStats : [],
      };
    } catch {
      return { lastRunAt: null, runningRunId: null, needs: [], dailyStats: [] };
    }
  }

  write(state: LearningState): void {
    if (!this.filePath) {
      this.inMemoryState = state;
      return;
    }
    
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      writeFileSync(this.filePath, JSON.stringify(state, null, 2), 'utf8');
    } catch (err) {
      this.logger.error({ err, path: this.filePath }, 'Failed to persist learning state');
    }
  }
}
