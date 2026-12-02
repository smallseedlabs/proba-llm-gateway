/**
 * Autonomous learning scheduler. Runs periodically (default: daily) to let
 * the Brain learn from platform analytics, industry news, and competitor moves.
 * 
 * The Brain supervises its own learning, guided by training examples that show
 * HOW to learn (not WHAT to learn). Code enforces only safety constraints:
 * budgets, allowed verbs, source allowlist, no spend.
 */

import { readFileSync } from 'node:fs';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../logger.js';

export interface LearningSchedulerConfig {
  enabled: boolean;
  scheduleMs: number;
  maxWebReads: number;
  maxSaves: number;
  maxCostUsd: number;
  allowedSources: readonly string[];
  examplesFile: string;
}

export interface LearningExamples {
  version: string;
  description: string;
  examples: readonly unknown[];
  guidingPrinciples: readonly string[];
}

export class LearningScheduler {
  private timer?: NodeJS.Timeout;
  private examples?: LearningExamples;

  constructor(
    private readonly config: LearningSchedulerConfig,
    _clock: Clock,
    private readonly logger: Logger,
    private readonly onLearningRun: () => Promise<void>
  ) {}

  start(): void {
    if (!this.config.enabled) {
      this.logger.info('Learning scheduler disabled by config');
      return;
    }

    this.loadExamples();
    this.scheduleNext();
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

    this.timer = setTimeout(() => {
      void this.runLearning();
    }, this.config.scheduleMs);
  }

  private async runLearning(): Promise<void> {
    try {
      this.logger.info('Starting autonomous learning run');
      await this.onLearningRun();
      this.logger.info('Autonomous learning run completed');
    } catch (err) {
      this.logger.error({ err }, 'Autonomous learning run failed');
    } finally {
      this.scheduleNext();
    }
  }
}
