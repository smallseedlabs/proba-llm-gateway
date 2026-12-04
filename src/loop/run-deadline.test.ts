import { describe, expect, it } from 'vitest';
import { DEFAULT_RUN_DEADLINE_MS } from './coordinator.js';

describe('run deadline', () => {
  it('defaults to 180s, within the 600s a request may ask for', () => {
    expect(DEFAULT_RUN_DEADLINE_MS).toBe(180_000);
    expect(DEFAULT_RUN_DEADLINE_MS).toBeLessThanOrEqual(600_000);
  });
});
