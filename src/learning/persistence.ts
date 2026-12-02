/**
 * Learning run persistence for schedule survival across redeploys.
 * Stores lastRunAt to avoid setTimeout reset issues.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface LearningState {
  lastRunAt: string | null;
  runningRunId: string | null;
}

export class LearningStatePersistence {
  constructor(private readonly filePath: string) {}

  read(): LearningState {
    try {
      const raw = readFileSync(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      return {
        lastRunAt: typeof data.lastRunAt === 'string' ? data.lastRunAt : null,
        runningRunId: typeof data.runningRunId === 'string' ? data.runningRunId : null,
      };
    } catch {
      return { lastRunAt: null, runningRunId: null };
    }
  }

  write(state: LearningState): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      writeFileSync(this.filePath, JSON.stringify(state, null, 2), 'utf8');
    } catch {
      // Best-effort persist
    }
  }
}
