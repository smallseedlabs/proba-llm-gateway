/**
 * Need-driven learning scheduler. Runs when the brain flags learning needs,
 * not on a fixed schedule. Daily schedule is only the fallback.
 * 
 * Check interval (default 30min): if pending needs exist and limits allow,
 * start a learning run. Fallback: if no run within scheduleMs, do general sweep.
 */

import { readFileSync } from 'node:fs';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../logger.js';
import { LearningStatePersistence, type LearningState } from './persistence.js';
import { deduplicateNeeds, getPendingNeeds, type LearningNeed } from './needs.js';
import type { LearningNeedRecordResult, LearningNeedsPort } from './needs-port.js';

export interface LearningSchedulerConfig {
  enabled: boolean;
  checkIntervalMs: number;
  scheduleMs: number;
  maxRunsPerDay: number;
  maxDailyCostUsd: number;
  maxWebReads: number;
  maxSaves: number;
  maxCostUsd: number;
  allowedSources: readonly string[];
  examplesFile: string;
  runStoreDir: string;
}

export interface LearningExamples {
  version: string;
  description: string;
  examples: readonly unknown[];
  guidingPrinciples: readonly string[];
}

export class LearningScheduler implements LearningNeedsPort {
  private timer?: NodeJS.Timeout;
  private examples?: LearningExamples;
  private readonly persistence: LearningStatePersistence;
  private state: LearningState;

  constructor(
    private readonly config: LearningSchedulerConfig,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly onLearningRun: (needs: LearningNeed[]) => Promise<string>
  ) {
    this.persistence = new LearningStatePersistence(config.runStoreDir, logger);
    this.state = this.persistence.read();
  }

  start(): void {
    if (!this.config.enabled) {
      this.logger.info('Learning scheduler disabled by config');
      return;
    }

    this.loadExamples();
    this.scheduleNext();
    
    this.logger.info(
      { 
        checkIntervalMs: this.config.checkIntervalMs,
        maxRunsPerDay: this.config.maxRunsPerDay,
        maxDailyCostUsd: this.config.maxDailyCostUsd,
      },
      'Learning scheduler started'
    );
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.logger.info('Learning scheduler stopped');
    }
  }

  getExamples(): LearningExamples | undefined {
    return this.examples;
  }

  isRunning(): boolean {
    return this.state.runningRunId !== null;
  }

  recordNeed(need: Omit<LearningNeed, 'id' | 'createdAt'>): LearningNeedRecordResult {
    const dedupedNeed = deduplicateNeeds(this.state.needs, need);
    if (!dedupedNeed) {
      return { recorded: false, deduped: true };
    }
    this.state.needs.push(dedupedNeed);
    this.persistence.write(this.state);
    this.logger.info({ needId: dedupedNeed.id, topic: dedupedNeed.topic }, 'Learning need recorded');
    return { recorded: true, id: dedupedNeed.id };
  }

  resolveNeed(id: string, outcome: 'learned' | 'dismissed', note?: string): boolean {
    const need = this.state.needs.find(n => n.id === id);
    if (need && !need.resolvedAt) {
      need.resolvedAt = this.clock.isoNow();
      need.outcome = outcome;
      need.note = note;
      this.persistence.write(this.state);
      this.logger.info({ needId: id, outcome }, 'Learning need resolved');
      return true;
    }
    return false;
  }

  /** Run one check immediately (tests / admin). */
  async checkNow(): Promise<void> {
    await this.checkAndRun(false);
  }

  getNeeds(): LearningNeed[] {
    return [...this.state.needs];
  }

  async triggerManual(): Promise<string> {
    if (this.isRunning()) {
      throw new Error('Learning run already in progress');
    }
    const pending = getPendingNeeds(this.state.needs);
    return await this.runLearning(pending, 'manual');
  }

  private loadExamples(): void {
    try {
      const raw = readFileSync(this.config.examplesFile, 'utf8');
      this.examples = JSON.parse(raw) as LearningExamples;
      this.logger.info(
        { version: this.examples.version, exampleCount: this.examples.examples.length },
        'Loaded learning examples'
      );
    } catch (err) {
      this.logger.error({ err, file: this.config.examplesFile }, 'Failed to load learning examples');
      this.examples = undefined;
    }
  }

  private scheduleNext(): void {
    if (!this.config.enabled) return;
    this.timer = setTimeout(() => void this.checkAndRun(), this.config.checkIntervalMs);
  }

  private async checkAndRun(reschedule = true): Promise<void> {
    try {
      const now = this.clock.now().getTime();
      const today = this.clock.now().toISOString().split('T')[0];
      
      // Check daily limits
      const todayStats = this.state.dailyStats.find(s => s.date === today);
      const runsToday = todayStats?.runsStarted ?? 0;
      const costToday = todayStats?.costUsed ?? 0;
      
      if (runsToday >= this.config.maxRunsPerDay) {
        this.logger.info({ runsToday, max: this.config.maxRunsPerDay }, 'Daily run limit reached');
        return;
      }
      
      if (costToday >= this.config.maxDailyCostUsd) {
        this.logger.info({ costToday, max: this.config.maxDailyCostUsd }, 'Daily cost limit reached');
        return;
      }
      
      const pending = getPendingNeeds(this.state.needs);
      
      // Need-driven: run if needs exist
      if (pending.length > 0) {
        this.logger.info({ pendingCount: pending.length }, 'Starting need-driven learning run');
        await this.runLearning(pending, 'needs');
        return;
      }
      
      // Fallback: general sweep if overdue
      const lastRun = this.state.lastRunAt ? new Date(this.state.lastRunAt).getTime() : 0;
      const elapsed = now - lastRun;
      
      if (elapsed >= this.config.scheduleMs) {
        this.logger.info({ elapsedMs: elapsed }, 'Starting fallback general sweep (no recent learning)');
        await this.runLearning([], 'fallback');
      }
    } catch (err) {
      this.logger.error({ err }, 'Learning check failed');
    } finally {
      if (reschedule) this.scheduleNext();
    }
  }

  private async runLearning(needs: LearningNeed[], trigger: 'needs' | 'fallback' | 'manual'): Promise<string> {
    try {
      this.logger.info({ needsCount: needs.length, trigger }, 'Starting learning run');
      const runId = await this.onLearningRun(needs);
      this.state.runningRunId = runId;
      this.persistence.write(this.state);
      
      // Update daily stats
      const today = this.clock.now().toISOString().split('T')[0];
      let todayStats = this.state.dailyStats.find(s => s.date === today);
      if (!todayStats) {
        todayStats = { date: today, runsStarted: 0, costUsed: 0 };
        this.state.dailyStats.push(todayStats);
        // Keep only last 7 days
        this.state.dailyStats = this.state.dailyStats.slice(-7);
      }
      todayStats.runsStarted += 1;
      
      this.state.lastRunAt = this.clock.isoNow();
      this.state.runningRunId = null;
      this.persistence.write(this.state);
      
      this.logger.info({ runId, trigger }, 'Learning run completed');
      return runId;
    } catch (err) {
      this.logger.error({ err, trigger }, 'Learning run failed');
      this.state.runningRunId = null;
      this.persistence.write(this.state);
      throw err;
    }
  }
}
