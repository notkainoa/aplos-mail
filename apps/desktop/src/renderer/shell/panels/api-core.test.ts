/**
 * The running app's panel core, on made-up rows: triage goes through the screen's optimistic action and a refusal
 * comes back as a plain reason, corrections go through the record port, and the stand-in port fills a record from the
 * thread row until `mail.record` lands.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { PanelAction } from '@aplos/contract/panels/protocol';
import type { ThreadRow } from '../../data/contract-shapes';
import { createApiCore, type ApiCoreDeps, type Triage } from './api-core';
import { FAKE_KEYS, FAKE_THEME } from './fake-core';
import { laneOfSection, threadRecord, threadRecordPort } from './thread-records';

function row(extra: Partial<ThreadRow> = {}): ThreadRow {
  return {
    id: 't1',
    accountId: 'acc-1',
    rev: 1,
    subject: 'Q3 invoice',
    snippet: 'Attached is the invoice.',
    fromName: 'Ada Example',
    participants: [{ name: 'Ada Example', address: 'ada@example.test' }],
    lastDate: 1_700_000_000_000,
    messageCount: 2,
    unreadCount: 1,
    partial: false,
    unread: true,
    flagged: false,
    hasAttachments: false,
    labels: [],
    workflow: { status: 'new' },
    rank: { lane: 'do', importance: 'important', source: 'ai', dueBand: 3 },
    summary: { state: 'ready', text: 'Ada needs the Q3 invoice approved by Friday.' },
    fromLater: false,
    unsubscribe: false,
    ...extra,
  } as ThreadRow;
}

function coreWith(act: ApiCoreDeps['act'], lanes: string[] = []) {
  const rows = new Map([['t1', row()]]);
  return createApiCore({
    records: threadRecordPort({
      row: id => rows.get(id),
      why: async () => undefined,
      lane: (_id, lane) => {
        lanes.push(lane);
        return Promise.resolve();
      },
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

test('a section correction moves the lane; how it’s shown is refused until mail.correct lands', async () => {
  const lanes: string[] = [];
  const core = coreWith(() => Promise.resolve(), lanes);
  const moved = await core.apply('c1', { op: 'correct', conversationId: 't1', section: 'updates' });
  assert.deepEqual(moved, { ok: true });
  assert.deepEqual(lanes, ['update']);
  const shown = await core.apply('c2', { op: 'correct', conversationId: 't1', treatment: 'line' });
  assert.equal(shown.ok, false);
});

test('the stand-in record comes from the row: section, short version, headers', async () => {
  const core = coreWith(() => Promise.resolve());
  const record = await core.record('t1');
  assert.equal(record?.section, 'needsYou');
  assert.equal(record?.short, 'Ada needs the Q3 invoice approved by Friday.');
  assert.equal(record?.decidedBy, 'thinking');
  assert.equal(record?.sure, false);
  assert.equal(record?.headers.from.address, 'ada@example.test');
  assert.equal(await core.record('missing'), undefined);
});

test('a record names the "why it’s here" sentence when the engine has one', () => {
  const record = threadRecord(row(), {
    threadId: 't1',
    sentence: 'Ada asked you a question.',
    lane: 'do',
    rankSource: 'ai',
  });
  assert.equal(record.why, 'Ada asked you a question.');
  assert.equal(laneOfSection('newsletters'), 'low');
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
