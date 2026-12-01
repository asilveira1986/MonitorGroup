import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeTabReturns, type RealtimeLogRow } from './realtime-log-summary.ts';

const row = (event: string, channel: string, n: number, users: number, avg: number | null, max: number | null): RealtimeLogRow => ({ event, channel, n, users, avg_down_ms: avg, max_down_ms: max });

test('voltas à aba: soma por pessoa (maior número de pessoas), média ponderada e máximo; quedas ficam de fora', () => {
  const s = summarizeTabReturns([
    row('resync_visible', 'app-realtime', 300, 39, 400_000, 8_800_000),
    row('resync_visible', 'private-chats', 100, 35, 600_000, 5_000_000),
    row('error', 'app-realtime', 31, 18, null, null),
  ]);
  assert.deepEqual(s, { people: 39, returns: 300, records: 400, avgAwayMs: 450_000, maxAwayMs: 8_800_000 });
  assert.equal(summarizeTabReturns([row('error', 'x', 1, 1, null, null)]), null);
});
