// Home's record calls over `api.record`: the arguments each method sends, a gone conversation as undefined, and the
// feed re-read on each `Record` state frame.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DataApi } from '../../../src/renderer/data';
import {
  followRecords,
  recordCallsFrom,
} from '../../../src/renderer/screens/home/live/recordCalls';
import { homeRecord } from '../panel/homeFixtures';

const sample = homeRecord(
  { name: 'Ada Example', subject: 'Lunch', job: 'ask', section: 'needsYou', treatment: 'brief' },
  1,
);

function fakeRecordApi(failGet?: unknown) {
  const sent: { method: string; args: unknown }[] = [];
  const api = {
    get: async (args: unknown) => {
      sent.push({ method: 'get', args });
      if (failGet) throw failGet;
      return { record: sample };
    },
    home: async (args: unknown) => {
      sent.push({ method: 'home', args });
      return { order: ['needsYou'], records: [sample] };
    },
    correct: async (args: unknown) => {
      sent.push({ method: 'correct', args });
      return { receipt: {}, undo: null, offers: [] };
    },
    undo: async () => ({ receipt: {} }),
  } as unknown as DataApi['record'];
  return { api, sent };
}

test('each call sends its contract arguments', async () => {
  const { api, sent } = fakeRecordApi();
  const calls = recordCallsFrom(api);
  assert.deepEqual(await calls.home({ after: 'x', limit: 1_000 }), {
    order: ['needsYou'],
    records: [sample],
  });
  assert.equal(await calls.get(sample.conversationId), sample);
  const fix = {
    conversationId: sample.conversationId,
    section: 'updates',
    treatment: 'line',
  } as const;
  await calls.correct(fix);
  assert.deepEqual(sent, [
    { method: 'home', args: { after: 'x', limit: 1_000 } },
    { method: 'get', args: { conversationId: sample.conversationId } },
    { method: 'correct', args: fix },
  ]);
});

test('a conversation that is gone reads as undefined; other failures still throw', async () => {
  const gone = recordCallsFrom(fakeRecordApi({ type: 'notFound', message: 'gone' }).api);
  assert.equal(await gone.get('c1'), undefined);
  const broken = recordCallsFrom(fakeRecordApi(new Error('engine away')).api);
  await assert.rejects(broken.get('c1'), /engine away/);
});

test('each Record state frame asks the feed to read again, until stopped', () => {
  let frame: (() => void) | undefined;
  let reads = 0;
  const stop = followRecords({ changed: () => void (reads += 1) }, listener => {
    frame = listener;
    return () => {
      frame = undefined;
    };
  });
  frame?.();
  frame?.();
  assert.equal(reads, 2);
  stop();
  assert.equal(frame, undefined);
});
