/**
 * Learning state persistence: needs, daily stats, lastRunAt.
 * Stored beside the runs directory (dirname(runStoreDir)/learning-state.json)
 * when runStoreDir is configured; otherwise in-memory.
 * Legacy path runStoreDir/learning-state.json is migrated on startup.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { LearningNeed, DailyLearningStats } from './needs.js';
import type { Logger } from '../logger.js';

export interface LearningState {
  lastRunAt: string | null;
  runningRunId: string | null;
  needs: LearningNeed[];
  dailyStats: DailyLearningStats[];
}

const emptyState = (): LearningState => ({
  lastRunAt: null,
  runningRunId: null,
  needs: [],
  dailyStats: [],
});

export class LearningStatePersistence {
  private readonly filePath: string | null;
  private readonly legacyFilePath: string | null;
  private inMemoryState: LearningState | null = null;

  constructor(runStoreDir: string, private readonly logger: Logger) {
    const trimmed = runStoreDir.trim();
    if (trimmed) {
      const runsDir = resolve(trimmed);
      this.legacyFilePath = join(runsDir, 'learning-state.json');
      this.filePath = join(dirname(runsDir), 'learning-state.json');
      this.migrateLegacyIfNeeded();
    } else {
      this.filePath = null;
      this.legacyFilePath = null;
      this.logger.info('Learning state will be in-memory only (runStoreDir not configured)');
    }
  }

  /** Absolute path used for persistence (null when in-memory). */
  path(): string | null {
    return this.filePath;
  }

  read(): LearningState {
    if (!this.filePath) {
      return this.inMemoryState ?? emptyState();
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
      return emptyState();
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

  private migrateLegacyIfNeeded(): void {
    if (!this.filePath || !this.legacyFilePath) return;
    if (this.filePath === this.legacyFilePath) return;
    try {
      if (existsSync(this.legacyFilePath) && !existsSync(this.filePath)) {
        mkdirSync(dirname(this.filePath), { recursive: true });
        renameSync(this.legacyFilePath, this.filePath);
        this.logger.info(
          { from: this.legacyFilePath, to: this.filePath },
          'Migrated learning state out of runs directory'
        );
      }
    } catch (err) {
      this.logger.warn(
        { err, from: this.legacyFilePath, to: this.filePath },
        'Failed to migrate legacy learning state'
      );
    }
  }
}
