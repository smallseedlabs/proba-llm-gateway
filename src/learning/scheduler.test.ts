import { describe, expect, it, vi } from 'vitest';
import { LearningScheduler } from './scheduler.js';
import { SystemClock } from '../adapters/system-clock.js';
import { createLogger } from '../logger.js';

describe('LearningScheduler', () => {
  it('does not start when disabled', () => {
    const onRun = vi.fn().mockResolvedValue('run-id');
    const scheduler = new LearningScheduler(
      {
        enabled: false,
        checkIntervalMs: 1000,
        scheduleMs: 86_400_000,
        maxRunsPerDay: 4,
        maxDailyCostUsd: 5.0,
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSources: [],
        examplesFile: 'config/learning-examples.json',
        runStoreDir: '',
      },
      new SystemClock(),
      createLogger('silent'),
      onRun
    );

    scheduler.start();
    expect(onRun).not.toHaveBeenCalled();
    scheduler.stop();
  });

  it('loads examples file on start', () => {
    const onRun = vi.fn().mockResolvedValue('run-id');
    const scheduler = new LearningScheduler(
      {
        enabled: true,
        checkIntervalMs: 1_800_000,
        scheduleMs: 86_400_000,
        maxRunsPerDay: 4,
        maxDailyCostUsd: 5.0,
        maxWebReads: 6,
        maxSaves: 5,
        maxCostUsd: 2.0,
        allowedSources: [],
        examplesFile: 'config/learning-examples.json',
        runStoreDir: '',
      },
      new SystemClock(),
      createLogger('silent'),
      onRun
    );

    scheduler.start();
    const examples = scheduler.getExamples();
    expect(examples).toBeDefined();
    expect(examples?.version).toBe('0.1.0');
    expect(examples?.examples).toBeInstanceOf(Array);
    expect((examples?.examples ?? []).length).toBeGreaterThan(0);
    scheduler.stop();
  });
});
