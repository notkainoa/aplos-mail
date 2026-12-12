/**
 * The reader panel's core side, on made-up keys and fake actions: the panel gets the shell's resolved keys for the
 * reader and its lists, Done, Later and Trash run the reader's own optimistic actions, a refusal reads plainly, and a
 * key the panel hands back replays as the keydown the shell reads.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChord } from '../../commands/keys';
import type { PanelGrant, PanelRecord } from '@aplos/contract/panels/protocol';
import type { RecordPort } from '../../shell/panels/api-core';
import { apiRecordPort, type RecordCalls } from '../../shell/panels/api-records';
import type { InstalledPanel } from '../../shell/panels/installs';
import { createPanelWall, REFUSALS } from '../../shell/panels/wall';
import {
  correctionLine,
  createReaderCore,
  keyInitOf,
  learnSeeFull,
  mayLearnOpen,
  panelKeysOf,
  panelShows,
  readerGrantOf,
  refusalOf,
  replayChord,
  runTriage,
  type ReaderCoreCurrent,
  type SeeFullCalls,
} from './ReaderPanelHost';
import { BRIEF_RECORD, FULL_RECORD, LINE_RECORD } from './panel/fixtures';
import { READER_PANEL_MANIFEST } from './panel/manifest';
import { leftToControl } from './panel/readerKeys';
import type { ReaderActions } from './readerActions';

const CONVERSATION = 'c-ada@example.test';

function fakeActions(calls: string[]): ReaderActions {
  const settle = (name: string) => () => {
    calls.push(name);
    return name === 'later' ? Promise.reject(new Error('offline')) : Promise.resolve();
  };
  return {
    done: settle('done'),
    later: settle('later'),
    trash: settle('trash'),
  } as unknown as ReaderActions;
}

test('the panel gets the shell’s resolved keys for the reader, then its lists', () => {
  const registry = {
    bindingsFor: (context: string) =>
      context === 'reader'
        ? [{ chord: parseChord('shift+r'), commandId: 'reader.replyAll' }]
        : [{ chord: parseChord('e'), commandId: 'list.done' }],
  } as never;
  assert.deepEqual(panelKeysOf(registry).bindings, [
    { context: 'reader', chord: 'shift+r', command: 'reader.replyAll' },
    { context: 'list', chord: 'e', command: 'list.done' },
  ]);
});

test('Done, Later and Trash from the panel run the reader’s own optimistic actions', async () => {
  const calls: string[] = [];
  const actions = fakeActions(calls);
  await runTriage(actions, CONVERSATION, { op: 'done', conversationId: CONVERSATION });
  await runTriage(actions, CONVERSATION, { op: 'trash', conversationId: CONVERSATION });
  await assert.rejects(
    Promise.resolve(
      runTriage(actions, CONVERSATION, { op: 'later', conversationId: CONVERSATION }),
    ),
  );
  assert.deepEqual(calls, ['done', 'trash', 'later']);
});

test('a refusal reads as what could not be done', () => {
  assert.equal(refusalOf({ op: 'done', conversationId: CONVERSATION }), 'Couldn’t mark it done.');
  assert.equal(refusalOf({ op: 'send', draftId: 'd1' } as never), 'Couldn’t do that here.');
});

test('a key the panel hands back replays as the keydown the shell reads', () => {
  assert.deepEqual(
    { ...keyInitOf('shift+r'), bubbles: undefined, cancelable: undefined },
    {
      key: 'R',
      shiftKey: true,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      bubbles: undefined,
      cancelable: undefined,
    },
  );
  assert.equal(keyInitOf('Space').key, ' ');
  assert.equal(keyInitOf('alt+ArrowUp').altKey, true);
});

test('a correction’s toast says where it went, else how it’s shown now', () => {
  const at = { op: 'correct', conversationId: CONVERSATION } as const;
  assert.equal(correctionLine({ ...at, section: 'updates' }), 'Moved to Updates');
  assert.equal(correctionLine({ ...at, section: 'soccer' }), 'Moved to soccer');
  assert.equal(correctionLine({ ...at, treatment: 'line' }), 'Shown as a line');
  assert.equal(correctionLine({ ...at, treatment: 'hidden' }), 'Hidden');
});

test('a key handed back is pressed and let go, so the shell never holds it (held R dictates)', () => {
  const seen: string[] = [];
  const target = { dispatchEvent: (event: Event) => seen.push(event.type) > 0 } as EventTarget;
  replayChord(target, 'r', type => ({ type }) as Event);
  assert.deepEqual(seen, ['keydown', 'keyup']);
});

test('a copy of the reader you installed gets only what you gave it, ours what its manifest asks', () => {
  const updates: PanelGrant = { mail: ['updates'], depth: 'record', irreversible: [] };
  const panel = (source: 'default' | 'user', grant: PanelGrant | null): InstalledPanel => ({
    manifest: READER_PANEL_MANIFEST,
    source,
    grant,
    asksMore: false,
  });
  assert.equal(readerGrantOf(panel('default', null))?.mail, 'all');
  assert.deepEqual(readerGrantOf(panel('user', updates)), updates);
  assert.equal(readerGrantOf(undefined), null);
});

test('the panel shows a thread only with a record its grant covers (sent mail has none)', () => {
  const all: PanelGrant = { mail: 'all', depth: 'fullText', irreversible: [] };
  const other: PanelGrant = { mail: ['soccer'], depth: 'record', irreversible: [] };
  assert.equal(panelShows(BRIEF_RECORD, all), true);
  assert.equal(panelShows(undefined, all), false);
  assert.equal(panelShows(BRIEF_RECORD, other), false);
  assert.equal(panelShows(BRIEF_RECORD, null), false);
});

test('Space and Return on a focused button press the button, not the mail suggestion', () => {
  const button = { closest: (selector: string) => (selector.includes('button') ? {} : null) };
  const page = { closest: () => null };
  assert.equal(leftToControl('Space', button as unknown as EventTarget), true);
  assert.equal(leftToControl('Enter', button as unknown as EventTarget), true);
  assert.equal(leftToControl('Space', page as unknown as EventTarget), false);
  assert.equal(leftToControl('e', button as unknown as EventTarget), false);
  assert.equal(leftToControl('Space', null), false);
});

test('createReaderCore wires the panel grant independently into both createApiCore and apiRecordPort', async () => {
  const updatesRecord = { ...BRIEF_RECORD, conversationId: 't-updates', section: 'updates' };
  const secretRecord = { ...BRIEF_RECORD, conversationId: 't-secret', section: 'finance' };
  const grant: PanelGrant = { mail: ['updates'], depth: 'record', irreversible: [] };
  const current = {
    current: {
      threadId: 't-updates',
      actions: fakeActions([]),
      root: { current: null },
      registry: { bindingsFor: () => [] },
      source: 'user' as const,
    },
  };

  // 1) Isolate createApiCore's own grant wiring by supplying an unscoped, permissive RecordPort.
  let permissiveReadSections = 0;
  let permissiveCorrects = 0;
  const permissivePort: RecordPort = {
    record: async id => (id === 't-secret' ? secretRecord : updatesRecord),
    readSection: async () => {
      permissiveReadSections += 1;
      return { records: [secretRecord], next: 'raw-cursor' };
    },
    text: async () => [],
    correct: async () => {
      permissiveCorrects += 1;
      return { ok: true };
    },
  };
  const coreOverPermissive = createReaderCore(current, { grant, records: permissivePort });
  assert.equal(await coreOverPermissive.record('t-secret'), undefined);
  assert.deepEqual(await coreOverPermissive.readSection('finance', undefined, 20), { records: [] });
  assert.equal(permissiveReadSections, 0);
  assert.deepEqual(
    await coreOverPermissive.apply('op-1', {
      op: 'correct',
      conversationId: 't-updates',
      section: 'finance',
    }),
    { ok: false, reason: REFUSALS.section },
  );
  assert.equal(permissiveCorrects, 0);

  // 2) Isolate apiRecordPort's grant wiring directly and through createReaderCore's default port builder.
  let homeCalls = 0;
  let correctCalls = 0;
  const calls: RecordCalls = {
    get: async ({ conversationId }) => ({
      record: conversationId === 't-secret' ? secretRecord : updatesRecord,
    }),
    home: async () => {
      homeCalls += 1;
      return {
        order: ['updates', 'finance'],
        records: [updatesRecord, secretRecord],
        next: 'finance|1700000000|1',
      };
    },
    correct: async () => {
      correctCalls += 1;
      return { receipt: { opId: 'op-1' }, undo: null, offers: [] } as never;
    },
  };
  const scopedPort = apiRecordPort({ calls, grant });
  assert.equal(await scopedPort.record('t-secret'), undefined);
  assert.deepEqual(await scopedPort.readSection('finance', undefined, 20), { records: [] });
  assert.equal(homeCalls, 0);
  assert.deepEqual(
    await scopedPort.correct({ op: 'correct', conversationId: 't-updates', section: 'finance' }),
    { ok: false, reason: REFUSALS.section },
  );
  assert.equal(correctCalls, 0);

  const coreOverCalls = createReaderCore(current, { grant, calls });
  assert.equal(await coreOverCalls.record('t-secret'), undefined);
  assert.deepEqual(await coreOverCalls.record('t-updates'), updatesRecord);
  assert.deepEqual(await coreOverCalls.readSection('finance', undefined, 20), { records: [] });
  assert.equal(homeCalls, 0);
});

function seeFullCalls(record: PanelRecord | undefined | Error, learnFails = false) {
  const learned: string[] = [];
  const calls: SeeFullCalls = {
    record: async () => {
      if (record instanceof Error) throw record;
      return record;
    },
    learn: async (id, signal) => {
      learned.push(`${id}:${signal}`);
      if (learnFails) throw new Error('engine away');
    },
  };
  return { calls, learned };
}

test('opening the email while its short version stands is a See full press, told to the engine', async () => {
  const brief = seeFullCalls(BRIEF_RECORD);
  await learnSeeFull(brief.calls, BRIEF_RECORD.conversationId);
  assert.deepEqual(brief.learned, [`${BRIEF_RECORD.conversationId}:seeFull`]);
  const line = seeFullCalls(LINE_RECORD);
  await learnSeeFull(line.calls, LINE_RECORD.conversationId);
  assert.deepEqual(line.learned, [`${LINE_RECORD.conversationId}:seeFull`]);
});

test('the email the panel opens by itself (shown in full, or no record) is not a press', async () => {
  const full = seeFullCalls(FULL_RECORD);
  await learnSeeFull(full.calls, FULL_RECORD.conversationId);
  const none = seeFullCalls(undefined);
  await learnSeeFull(none.calls, 'c-none');
  assert.deepEqual([...full.learned, ...none.learned], []);
});

test('a failed record read or learn call is dropped, never thrown', async () => {
  await learnSeeFull(seeFullCalls(new Error('offline')).calls, 'c-x');
  const failing = seeFullCalls(BRIEF_RECORD, true);
  await learnSeeFull(failing.calls, BRIEF_RECORD.conversationId);
  assert.equal(failing.learned.length, 1);
});

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function panelWallSetup(source: InstalledPanel['source'] | null, threadId: string) {
  const byId = new Map<string, PanelRecord>([
    [BRIEF_RECORD.conversationId, BRIEF_RECORD],
    [LINE_RECORD.conversationId, LINE_RECORD],
    [FULL_RECORD.conversationId, FULL_RECORD],
  ]);
  const learned: string[] = [];
  const records: RecordPort = {
    record: async id => byId.get(id),
    readSection: async () => ({ records: [] }),
    text: async () => [],
    correct: async () => ({ ok: true }),
  };
  const current: { current: ReaderCoreCurrent } = {
    current: {
      threadId,
      actions: fakeActions([]),
      root: { current: null },
      registry: { bindingsFor: () => [] },
      source,
    },
  };
  const core = createReaderCore(current, {
    records,
    learn: async (id, signal) => {
      learned.push(`${id}:${signal}`);
    },
  });
  const wall = createPanelWall({
    manifest: READER_PANEL_MANIFEST,
    grant: { mail: 'all', depth: 'record', irreversible: [] },
    core,
    post: () => undefined,
  });
  return { wall, learned, current };
}

test('security: a custom reader panel invoking open cannot forge learning history', async () => {
  assert.equal(
    mayLearnOpen('user', BRIEF_RECORD.conversationId, BRIEF_RECORD.conversationId),
    false,
  );
  assert.equal(mayLearnOpen(null, BRIEF_RECORD.conversationId, BRIEF_RECORD.conversationId), false);
  const { wall, learned } = panelWallSetup('user', BRIEF_RECORD.conversationId);
  await wall.receive({ v: 1, type: 'hello', panel: READER_PANEL_MANIFEST.name });
  await wall.receive({ v: 1, type: 'open', conversationId: BRIEF_RECORD.conversationId });
  await wall.receive({ v: 1, type: 'open', conversationId: LINE_RECORD.conversationId });
  await tick();
  assert.deepEqual(learned, []);
});

test('the default reader panel records See full only for the shown short-standing conversation', async () => {
  const { wall, learned, current } = panelWallSetup('default', BRIEF_RECORD.conversationId);
  await wall.receive({ v: 1, type: 'hello', panel: READER_PANEL_MANIFEST.name });
  // Another visible conversation outside the one on screen never records a signal.
  await wall.receive({ v: 1, type: 'open', conversationId: LINE_RECORD.conversationId });
  await tick();
  assert.deepEqual(learned, []);
  // Genuine owner "See full email" on the currently shown short-standing record does record seeFull.
  await wall.receive({ v: 1, type: 'open', conversationId: BRIEF_RECORD.conversationId });
  await tick();
  assert.deepEqual(learned, [`${BRIEF_RECORD.conversationId}:seeFull`]);
  // Moving to a full-treatment record and auto-opening it records nothing.
  current.current = { ...current.current, threadId: FULL_RECORD.conversationId };
  await wall.receive({ v: 1, type: 'open', conversationId: FULL_RECORD.conversationId });
  await tick();
  assert.deepEqual(learned, [`${BRIEF_RECORD.conversationId}:seeFull`]);
});
