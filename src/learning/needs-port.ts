/**
 * Port for recording/resolving learning needs. Injected into dispatcher and run-loop;
 * LearningScheduler implements this. No globals.
 */

import type { LearningNeed } from './needs.js';

export interface LearningNeedRecordResult {
  recorded: boolean;
  id?: string;
  deduped?: boolean;
}

export interface LearningNeedsPort {
  recordNeed(need: Omit<LearningNeed, 'id' | 'createdAt'>): LearningNeedRecordResult;
  resolveNeed(id: string, outcome: 'learned' | 'dismissed', note?: string): boolean;
}
