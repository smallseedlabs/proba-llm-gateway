/**
 * Learning needs: what gaps the brain noticed and wants to research.
 * Need-driven learning: runs when needs exist, not on a fixed schedule.
 */

export interface LearningNeed {
  id: string;
  topic: string;
  why: string;
  evidence?: string;
  platform?: string;
  source: 'brain' | 'signal';
  createdAt: string;
  resolvedAt?: string;
  outcome?: 'learned' | 'dismissed';
  note?: string;
}

export interface DailyLearningStats {
  date: string;
  runsStarted: number;
  costUsed: number;
}

export function deduplicateNeeds(existing: LearningNeed[], newNeed: Omit<LearningNeed, 'id' | 'createdAt'>): LearningNeed | null {
  const normalized = newNeed.topic.toLowerCase().trim();
  for (const need of existing) {
    if (need.resolvedAt) continue;
    const existingNorm = need.topic.toLowerCase().trim();
    if (existingNorm === normalized || existingNorm.includes(normalized) || normalized.includes(existingNorm)) {
      return null;
    }
  }
  return {
    ...newNeed,
    id: `need-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
  };
}

export function getPendingNeeds(needs: LearningNeed[]): LearningNeed[] {
  return needs.filter(n => !n.resolvedAt);
}
