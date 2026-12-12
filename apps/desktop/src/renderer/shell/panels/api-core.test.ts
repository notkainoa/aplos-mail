/**
 * The running app's panel core, on made-up records: triage goes through the screen's optimistic action and a refusal
 * comes back as a plain reason, and records and corrections go through the engine's `api.record` calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  PanelAction,
  PanelGrant,
  PanelRecord,
  RecordChange,
} from '@aplos/contract/panels/protocol';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import { createApiCore, type ApiCoreDeps, type Correction, type Triage } from './api-core';
import { apiRecordPort, type Corrected, type RecordCalls } from './api-records';
import { createAppPanelCore, type AppPanelPorts } from './core';
import { createFakeCore, FAKE_KEYS, FAKE_THEME, fakeRecord } from './fake-core';
import { createPanelWall, REFUSALS } from './wall';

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

test('correct rejects moving conversations into ungranted target sections across all four chokepoints', async () => {
  const grant: PanelGrant = { mail: ['soccer', 'updates'], depth: 'record', irreversible: [] };
  const c1 = fakeRecord('c1', 'soccer');
  const manifest = PanelManifest.parse({
    name: 'soccer-board',
    title: 'Soccer board',
    mail: ['soccer', 'updates'],
    depth: 'record',
    commands: [],
    irreversible: [],
  });

  // 1. PanelWall
  const fakeCore = createFakeCore([c1]);
  const posted: unknown[] = [];
  const wall = createPanelWall({ manifest, grant, core: fakeCore, post: m => posted.push(m) });
  await wall.receive({ v: 1, type: 'hello', panel: manifest.name });
  await wall.receive({
    v: 1,
    type: 'propose',
    id: 'op-bad',
    action: { op: 'correct', conversationId: 'c1', section: 'finance' },
  });
  assert.deepEqual(posted.at(-1), {
    v: 1,
    type: 'refused',
    id: 'op-bad',
    reason: REFUSALS.section,
  });
  assert.deepEqual(fakeCore.applied, []);
  await wall.receive({
    v: 1,
    type: 'propose',
    id: 'op-ok',
    action: { op: 'correct', conversationId: 'c1', section: 'updates' },
  });
  assert.deepEqual(posted.at(-1), { v: 1, type: 'confirmed', id: 'op-ok' });

  // 2. AppPanelCore
  let coreCorrectCalls = 0;
  const appPorts: AppPanelPorts = {
    home: async () => ({ records: [] }),
    get: async () => c1,
    correct: async () => {
      coreCorrectCalls += 1;
    },
    act: async () => undefined,
    subscribe: () => () => undefined,
    open: () => undefined,
    messageIds: async () => [],
    messages: async () => [],
    body: async () => '',
    draft: async () => undefined,
    saveDraft: async () => {
      throw new Error('unused');
    },
    send: async () => undefined,
    ask: async () => false,
  };
  const appCore = createAppPanelCore(appPorts, 'Soccer board', { grant });
  assert.deepEqual(
    await appCore.apply('op-1', { op: 'correct', conversationId: 'c1', section: 'finance' }),
    { ok: false, reason: REFUSALS.section },
  );
  assert.deepEqual(
    await appCore.apply('op-2', { op: 'correct', conversationId: 'c1', section: '' }),
    { ok: false, reason: REFUSALS.section },
  );
  assert.equal(coreCorrectCalls, 0);
  assert.deepEqual(
    await appCore.apply('op-3', { op: 'correct', conversationId: 'c1', section: 'updates' }),
    { ok: true },
  );
  assert.equal(coreCorrectCalls, 1);

  // 3. ApiCore
  let apiCorrectCalls = 0;
  const apiCore = createApiCore({
    grant,
    records: {
      record: async id => (id === 'c1' ? c1 : undefined),
      readSection: async () => ({ records: [] }),
      text: async () => [],
      correct: async () => {
        apiCorrectCalls += 1;
        return { ok: true };
      },
    },
    act: () => Promise.resolve(),
    refusal: () => 'refused',
    open: () => undefined,
    key: () => undefined,
    keys: () => FAKE_KEYS,
    theme: () => FAKE_THEME,
    density: () => 'comfortable',
  });
  assert.deepEqual(
    await apiCore.apply('op-1', { op: 'correct', conversationId: 'c1', section: 'finance' }),
    { ok: false, reason: REFUSALS.section },
  );
  assert.equal(apiCorrectCalls, 0);
  assert.deepEqual(
    await apiCore.apply('op-2', { op: 'correct', conversationId: 'c1', section: 'updates' }),
    { ok: true },
  );
  assert.equal(apiCorrectCalls, 1);

  // 4. apiRecordPort
  let portCorrectCalls = 0;
  const recordPort = apiRecordPort({
    grant,
    calls: {
      get: async () => ({ record: c1 }),
      home: async () => ({ order: [], records: [] }),
      correct: async () => {
        portCorrectCalls += 1;
        return { receipt: { opId: 'op-1' }, undo: null, offers: [] } as never;
      },
    },
  });
  assert.deepEqual(
    await recordPort.correct({ op: 'correct', conversationId: 'c1', section: 'finance' }),
    { ok: false, reason: REFUSALS.section },
  );
  assert.equal(portCorrectCalls, 0);
  assert.deepEqual(
    await recordPort.correct({ op: 'correct', conversationId: 'c1', section: 'updates' }),
    { ok: true },
  );
  assert.equal(portCorrectCalls, 1);
});

test('ApiCore wraps raw RecordPort cursors in section-bound tokens and bounds seenSections', async () => {
  const grant: PanelGrant = { mail: ['soccer', 'updates'], depth: 'record', irreversible: [] };
  const rawAfterCalls: (string | undefined)[] = [];
  const soccerRec = fakeRecord('c-soc', 'soccer');
  const apiCore = createApiCore({
    grant,
    records: {
      record: async id => fakeRecord(id, 'soccer'),
      readSection: async (_section, after) => {
        rawAfterCalls.push(after);
        return { records: [soccerRec], next: 'finance|1700000000000|raw-cursor' };
      },
      text: async () => [],
      correct: async () => ({ ok: true }),
    },
    act: () => Promise.resolve(),
    refusal: () => 'refused',
    open: () => undefined,
    key: () => undefined,
    keys: () => FAKE_KEYS,
    theme: () => FAKE_THEME,
    density: () => 'comfortable',
  });

  const page1 = await apiCore.readSection('soccer', undefined, 10);
  assert.ok(page1.next !== undefined && !page1.next.includes('finance'));
  assert.notEqual(page1.next, 'finance|1700000000000|raw-cursor');

  // Forged raw cursor or cross-section token never reaches RecordPort.
  const beforeCalls = rawAfterCalls.length;
  assert.deepEqual(await apiCore.readSection('soccer', 'finance|1700000000000|raw-cursor', 10), {
    records: [],
  });
  assert.deepEqual(await apiCore.readSection('updates', page1.next, 10), { records: [] });
  assert.equal(rawAfterCalls.length, beforeCalls);

  // Same-section valid token resolves to the underlying cursor.
  await apiCore.readSection('soccer', page1.next, 10);
  assert.equal(rawAfterCalls.at(-1), 'finance|1700000000000|raw-cursor');

  // Reading > 2,000 distinct records evicts the oldest seenSections entry (bounded memory).
  for (let i = 0; i < 2_005; i++) await apiCore.record(`rec-${i}`);
  const heard: RecordChange[][] = [];
  apiCore.onChange(changes => heard.push(changes));
  apiCore.emit([
    { change: 'moved', record: fakeRecord('rec-0', 'finance') },
    { change: 'moved', record: fakeRecord('rec-2004', 'finance') },
  ]);
  assert.deepEqual(heard, [[{ change: 'removed', conversationId: 'rec-2004', section: 'soccer' }]]);
});
