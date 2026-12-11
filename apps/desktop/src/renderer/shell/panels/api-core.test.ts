/**
 * The running app's panel core, on made-up records: triage goes through the screen's optimistic action and a refusal
 * comes back as a plain reason, and records and corrections go through the engine's `api.record` calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { PanelAction, PanelRecord } from '@aplos/contract/panels/protocol';
import { createApiCore, type ApiCoreDeps, type Correction, type Triage } from './api-core';
import { apiRecordPort, type Corrected, type RecordCalls } from './api-records';
import { FAKE_KEYS, FAKE_THEME } from './fake-core';

const RECORD: PanelRecord = {
  conversationId: 't1',
  accountId: 'acc-1',
  decidedFrom: 'm1',
  job: 'ask',
  section: 'needsYou',
  treatment: 'brief',
  short: 'Ada needs the Q3 invoice approved by Friday.',
  why: 'Ada asked you a question.',
  sure: false,
  decidedBy: 'thinking',
  decidedAt: 1_700_000_000_000,
  headers: {
    from: { name: 'Ada Example', address: 'ada@example.test' },
    subject: 'Q3 invoice',
    date: 1_700_000_000_000,
    unread: true,
    messageCount: 2,
  },
};
const LATER: PanelRecord = { ...RECORD, conversationId: 't2', section: 'updates' };

interface Calls {
  corrections: unknown[];
  heard: [Correction, Corrected][];
}

function fakeCalls(calls: Calls, refuse = false): RecordCalls {
  const records = new Map([
    ['t1', RECORD],
    ['t2', LATER],
  ]);
  return {
    get: async ({ conversationId }) => {
      const record = records.get(conversationId);
      if (!record) throw new Error('That conversation has no record yet.');
      return { record };
    },
    home: async () => ({ order: ['needsYou', 'updates'], records: [RECORD, LATER], next: 'p2' }),
    correct: async args => {
      calls.corrections.push(args);
      if (refuse) throw new Error('offline');
      return {
        receipt: { opId: 'op-1', appliedState: 1 },
        undo: { conversationId: args.conversationId, historyId: null, newest: 1 },
        offers: [],
      } as unknown as Corrected;
    },
  } as RecordCalls;
}

function coreWith(
  act: ApiCoreDeps['act'],
  calls: Calls = { corrections: [], heard: [] },
  refuse = false,
) {
  return createApiCore({
    records: apiRecordPort({
      calls: fakeCalls(calls, refuse),
      corrected: (correction, result) => calls.heard.push([correction, result]),
    }),
    act,
    refusal: action => `Couldn’t ${action.op}.`,
    open: () => undefined,
    key: () => undefined,
    keys: () => FAKE_KEYS,
    theme: () => FAKE_THEME,
    density: () => 'comfortable',
  });
}

const done: PanelAction = { op: 'done', conversationId: 't1' };

test('a confirmed triage change answers ok, a refused one with the core’s reason', async () => {
  const ran: Triage[] = [];
  const ok = coreWith(action => {
    ran.push(action);
    return Promise.resolve();
  });
  assert.deepEqual(await ok.apply('a1', done), { ok: true });
  assert.deepEqual(ran, [done]);
  const refused = coreWith(() => Promise.reject(new Error('offline')));
  assert.deepEqual(await refused.apply('a1', done), { ok: false, reason: 'Couldn’t done.' });
});

test('a change with nothing to run on is refused plainly', async () => {
  const core = coreWith(() => null);
  const answer = await core.apply('a1', done);
  assert.equal(answer.ok, false);
});

test('a correction keeps what it does not change, and the screen hears its undo', async () => {
  const calls: Calls = { corrections: [], heard: [] };
  const core = coreWith(() => Promise.resolve(), calls);
  const moved = await core.apply('c1', { op: 'correct', conversationId: 't1', section: 'updates' });
  assert.deepEqual(moved, { ok: true });
  const shown = await core.apply('c2', { op: 'correct', conversationId: 't1', treatment: 'line' });
  assert.deepEqual(shown, { ok: true });
  assert.deepEqual(calls.corrections, [
    { conversationId: 't1', section: 'updates', treatment: 'brief' },
    { conversationId: 't1', section: 'needsYou', treatment: 'line' },
  ]);
  assert.equal(calls.heard.length, 2);
  assert.equal(calls.heard[0]?.[1].undo?.conversationId, 't1');
});

test('a refused correction, or one with no record, answers plainly and tells the screen nothing', async () => {
  const calls: Calls = { corrections: [], heard: [] };
  const refused = coreWith(() => Promise.resolve(), calls, true);
  const answer = await refused.apply('c1', {
    op: 'correct',
    conversationId: 't1',
    section: 'updates',
  });
  assert.deepEqual(answer, { ok: false, reason: 'Couldn’t change that.' });
  const missing = await refused.apply('c2', {
    op: 'correct',
    conversationId: 'gone',
    treatment: 'line',
  });
  assert.equal(missing.ok, false);
  assert.equal(calls.corrections.length, 1);
  assert.deepEqual(calls.heard, []);
});

test('the record is the engine’s, and a conversation with none yet reads as missing', async () => {
  const core = coreWith(() => Promise.resolve());
  assert.deepEqual(await core.record('t1'), RECORD);
  assert.equal(await core.record('missing'), undefined);
  assert.deepEqual(await core.text('t1'), []);
});

test('a section page keeps that section’s records behind an opaque section-bound cursor', async () => {
  const core = coreWith(() => Promise.resolve());
  const updates = await core.readSection('updates', undefined, 10);
  assert.deepEqual(updates.records, [LATER]);
  assert.ok(updates.next !== undefined && updates.next !== 'p2', 'raw cursor never leaks');
  assert.deepEqual(await core.readSection('needsYou', updates.next, 10), { records: [] });
  assert.deepEqual(await core.readSection('needsYou', undefined, 10), { records: [RECORD] });
});

test('emit reaches every listener until it unsubscribes', () => {
  const core = coreWith(() => Promise.resolve());
  const heard: number[] = [];
  const stop = core.onChange(changes => heard.push(changes.length));
  core.emit([{ change: 'removed', conversationId: 't1', section: 'needsYou' }]);
  stop();
  core.emit([]);
  assert.deepEqual(heard, [1]);
});
