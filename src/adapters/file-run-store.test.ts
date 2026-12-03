import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileRunStore } from './file-run-store.js';
import type { RunRecord } from '../ports/run-store.js';
import { emptyUsageTotals } from '../types/usage.js';
import { testRunRequest } from '../testing/fixtures.js';

function sampleRun(overrides: Partial<RunRecord> = {}): RunRecord {
  const request = testRunRequest();
  return {
    key: 'issuer\nsub\nidem-1',
    runId: '11111111-1111-4111-8111-111111111111',
    callerIss: 'proba-hub',
    callerSub: 'hub',
    idempotencyKey: 'idem-1',
    fingerprint: 'fp',
    state: 'completed',
    request,
    messages: [],
    iteration: 1,
    usage: emptyUsageTotals(),
    llmTurns: [],
    toolTurns: [],
    domainState: {},
    events: [{ eventId: 'evt-1' } as RunRecord['events'][number]],
    publishedEventIds: [],
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('FileRunStore defensive load', () => {
  it('starts and lists runs when the runs dir contains learning-state.json and malformed json', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proba-gw-runs-defensive-'));
    try {
      await mkdir(dir, { recursive: true });
      const store = new FileRunStore(dir);
      const run = sampleRun();
      await store.put(run);

      await writeFile(
        join(dir, 'learning-state.json'),
        JSON.stringify({ lastRunAt: '2024-01-01T00:00:00.000Z', needs: [] }),
        'utf8'
      );
      await writeFile(join(dir, 'broken.json'), '{not-json', 'utf8');
      await writeFile(join(dir, 'not-a-run.json'), JSON.stringify({ hello: 'world' }), 'utf8');

      const unpublished = await store.unpublished();
      expect(unpublished).toHaveLength(1);
      expect(unpublished[0]?.runId).toBe(run.runId);

      const loaded = await store.getByRunId(run.runId);
      expect(loaded?.key).toBe(run.key);
      expect(loaded?.events).toHaveLength(1);

      await store.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
