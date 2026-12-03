import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LearningStatePersistence } from './persistence.js';
import { createLogger } from '../logger.js';

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

describe('LearningStatePersistence', () => {
  it('persists and reloads at the sibling path outside the runs dir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'proba-gw-learning-'));
    const runsDir = join(root, 'runs');
    await mkdir(runsDir, { recursive: true });
    try {
      const persistence = new LearningStatePersistence(runsDir, createLogger('silent'));
      const expectedPath = join(root, 'learning-state.json');
      expect(persistence.path()).toBe(expectedPath);

      persistence.write({
        lastRunAt: '2024-06-01T12:00:00.000Z',
        runningRunId: null,
        needs: [
          {
            id: 'need-1',
            topic: 'Reddit B2B',
            why: 'gap',
            source: 'brain',
            createdAt: '2024-06-01T11:00:00.000Z',
          },
        ],
        dailyStats: [{ date: '2024-06-01', runsStarted: 1, costUsed: 0.5 }],
      });

      expect(await pathExists(expectedPath)).toBe(true);
      expect(await pathExists(join(runsDir, 'learning-state.json'))).toBe(false);

      const reloaded = new LearningStatePersistence(runsDir, createLogger('silent'));
      const state = reloaded.read();
      expect(state.lastRunAt).toBe('2024-06-01T12:00:00.000Z');
      expect(state.needs).toHaveLength(1);
      expect(state.needs[0]?.topic).toBe('Reddit B2B');
      expect(state.dailyStats[0]?.runsStarted).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('migrates legacy learning-state.json from the runs dir to the sibling path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'proba-gw-learning-mig-'));
    const runsDir = join(root, 'runs');
    await mkdir(runsDir, { recursive: true });
    const legacyPath = join(runsDir, 'learning-state.json');
    const newPath = join(dirname(runsDir), 'learning-state.json');
    try {
      await writeFile(
        legacyPath,
        JSON.stringify({
          lastRunAt: '2024-05-01T00:00:00.000Z',
          runningRunId: null,
          needs: [],
          dailyStats: [],
        }),
        'utf8'
      );

      const persistence = new LearningStatePersistence(runsDir, createLogger('silent'));
      expect(persistence.path()).toBe(newPath);
      expect(await pathExists(newPath)).toBe(true);
      expect(await pathExists(legacyPath)).toBe(false);

      const state = persistence.read();
      expect(state.lastRunAt).toBe('2024-05-01T00:00:00.000Z');

      const raw = JSON.parse(await readFile(newPath, 'utf8'));
      expect(raw.lastRunAt).toBe('2024-05-01T00:00:00.000Z');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
