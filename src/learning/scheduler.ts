/**
 * Autonomous learning scheduler. Runs periodically (default: daily) to let
 * the Brain learn from platform analytics, industry news, and competitor moves.
 * 
 * The Brain supervises its own learning, guided by training examples that show
 * HOW to learn (not WHAT to learn). Code enforces only safety constraints:
 * budgets, allowed verbs, source allowlist, no spend.
 * 
 * Schedule survives redeploys by persisting lastRunAt.
 */

import { readFileSync } from 'node:fs';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../logger.js';
import { LearningStatePersistence, type LearningState } from './persistence.js';

export interface LearningSchedulerConfig {
  enabled: boolean;
  scheduleMs: number;
  maxWebReads: number;
  maxSaves: number;
  maxCostUsd: number;
  allowedSources: readonly string[];
  examplesFile: string;
  stateFile: string;
}

export interface LearningExamples {
  version: string;
  description: string;
  examples: readonly unknown[];
  guidingPrinciples: readonly string[];
}

const STARTUP_DELAY_MS = 60_000;

export class LearningScheduler {
  private timer?: NodeJS.Timeout;
  private examples?: LearningExamples;
  private readonly persistence: LearningStatePersistence;
  private state: LearningState;

  constructor(
    private readonly config: LearningSchedulerConfig,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly onLearningRun: () => Promise<string>
  ) {
    this.persistence = new LearningStatePersistence(config.stateFile);
    this.state = this.persistence.read();
  }

  start(): void {
    if (!this.config.enabled) {
      this.logger.info('Learning scheduler disabled by config');
      return;
    }

    this.loadExamples();
    
    const now = this.clock.now().getTime();
    const lastRun = this.state.lastRunAt ? new Date(this.state.lastRunAt).getTime() : 0;
    const elapsed = now - lastRun;
    
    if (elapsed >= this.config.scheduleMs) {
      // Overdue: schedule with startup delay
      this.logger.info({ elapsedMs: elapsed, scheduleMs: this.config.scheduleMs }, 'Learning run overdue, scheduling after startup delay');
      this.timer = setTimeout(() => void this.runLearning(), STARTUP_DELAY_MS);
    } else {
      // Not yet due: schedule remainder
      const remainder = this.config.scheduleMs - elapsed;
      this.logger.info({ remainderMs: remainder }, 'Learning run scheduled');
      this.timer = setTimeout(() => void this.runLearning(), remainder);
    }
    
    this.logger.info(
      { scheduleMs: this.config.scheduleMs, maxWebReads: this.config.maxWebReads, maxSaves: this.config.maxSaves },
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

  async triggerManual(): Promise<string> {
    if (this.isRunning()) {
      throw new Error('Learning run already in progress');
    }
    return await this.runLearning();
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
    this.timer = setTimeout(() => void this.runLearning(), this.config.scheduleMs);
  }

  private async runLearning(): Promise<string> {
    try {
      this.logger.info('Starting autonomous learning run');
      const runId = await this.onLearningRun();
      this.state.runningRunId = runId;
      this.persistence.write(this.state);
      
      // Note: run completes asynchronously; we don't wait
      this.state.lastRunAt = this.clock.isoNow();
      this.state.runningRunId = null;
      this.persistence.write(this.state);
      
      this.logger.info({ runId }, 'Autonomous learning run completed');
      return runId;
    } catch (err) {
      this.logger.error({ err }, 'Autonomous learning run failed');
      this.state.runningRunId = null;
      this.persistence.write(this.state);
      throw err;
    } finally {
      this.scheduleNext();
    }
  }
}
