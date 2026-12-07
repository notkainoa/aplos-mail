/**
 * The reader panel's core side, on made-up keys and fake actions: the panel gets the shell's resolved keys for the
 * reader and its lists, Done, Later and Trash run the reader's own optimistic actions, a refusal reads plainly, and a
 * key the panel hands back replays as the keydown the shell reads.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChord } from '../../commands/keys';
import { correctionLine, keyInitOf, panelKeysOf, refusalOf, runTriage } from './ReaderPanelHost';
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
