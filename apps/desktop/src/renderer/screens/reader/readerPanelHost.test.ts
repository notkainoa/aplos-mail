/**
 * The reader panel's core side, on made-up keys and fake actions: the panel gets the shell's resolved keys for the
 * reader and its lists, Done, Later and Trash run the reader's own optimistic actions, a refusal reads plainly, and a
 * key the panel hands back replays as the keydown the shell reads.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChord } from '../../commands/keys';
import type { PanelGrant } from '@aplos/contract/panels/protocol';
import type { RecordCalls } from '../../shell/panels/api-records';
import type { InstalledPanel } from '../../shell/panels/installs';
import { REFUSALS } from '../../shell/panels/wall';
import {
  correctionLine,
  keyInitOf,
  panelKeysOf,
  panelShows,
  readerCore,
  readerGrantOf,
  refusalOf,
  replayChord,
  runTriage,
} from './ReaderPanelHost';
import { BRIEF_RECORD } from './panel/fixtures';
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

test('readerCore wires the panel grant into both apiRecordPort and createApiCore', async () => {
  const updatesRecord = { ...BRIEF_RECORD, conversationId: 't-updates', section: 'updates' };
  const secretRecord = { ...BRIEF_RECORD, conversationId: 't-secret', section: 'finance' };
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
  const grant: PanelGrant = { mail: ['updates'], depth: 'record', irreversible: [] };
  const core = readerCore(
    {
      current: {
        threadId: 't-updates',
        actions: fakeActions([]),
        root: { current: null },
        registry: { bindingsFor: () => [] },
      },
    },
    grant,
    calls,
  );

  // Out-of-grant record and section reads are blocked at the core/record port boundary.
  assert.equal(await core.record('t-secret'), undefined);
  assert.deepEqual(await core.record('t-updates'), updatesRecord);
  assert.deepEqual(await core.readSection('finance', undefined, 20), { records: [] });
  assert.equal(homeCalls, 0);

  // Moving an in-grant conversation into an ungranted target section is refused.
  assert.deepEqual(
    await core.apply('op-1', { op: 'correct', conversationId: 't-updates', section: 'finance' }),
    { ok: false, reason: REFUSALS.section },
  );
  assert.equal(correctCalls, 0);
});
