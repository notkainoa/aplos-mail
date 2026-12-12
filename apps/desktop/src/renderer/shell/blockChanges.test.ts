import assert from 'node:assert/strict';
import test from 'node:test';
import type { LocalUndo, OutsideBlockChange } from '../data';
import type { BlockWrite } from '../screens/settings/blocks/source';
import { UNDO_FAILED, watchOutsideBlockChanges, type OutsideChangeDeps } from './blockChanges';
import type { PushedToast } from './index';

const SOCCER = { kind: 'section', name: 'Soccer' } as const;

function rig(answer: () => Promise<BlockWrite> = () => Promise.resolve({ ok: true })) {
  const toasts: PushedToast[] = [];
  const dismissed: string[] = [];
  const stack: { entry: LocalUndo; forgotten: boolean }[] = [];
  const restores: [string, string][] = [];
  const deps: OutsideChangeDeps = {
    pushToast: toast => {
      toasts.push(toast);
      return toast.id;
    },
    dismissToast: id => void dismissed.push(id),
    pushUndoEntry: entry => {
      const item = { entry, forgotten: false };
      stack.push(item);
      return { id: `u${stack.length}`, forget: () => void (item.forgotten = true) };
    },
    restore: (ref, versionId) => {
      restores.push([ref.name, versionId]);
      return answer();
    },
  };
  let send: (changes: readonly OutsideBlockChange[]) => void = () => undefined;
  const stop = watchOutsideBlockChanges(listener => {
    send = listener;
    return () => {
      send = () => undefined;
    };
  }, deps);
  return { toasts, dismissed, stack, restores, send: (c: OutsideBlockChange[]) => send(c), stop };
}

const settle = () => new Promise(r => setTimeout(r, 0));

test("an outside change shows its line with Undo, and the toast's Undo restores the kept version once", async () => {
  const r = rig();
  r.send([{ line: 'New section Soccer.', ref: SOCCER, undo: 'v1' }]);
  assert.equal(r.toasts.length, 1);
  const toast = r.toasts[0]!;
  assert.equal(toast.message, 'New section Soccer.');
  assert.equal(toast.kind, 'info');
  assert.equal(toast.undoable, true);
  assert.deepEqual(toast.actions, [{ id: 'undo', label: 'Undo', keysFrom: 'app.undo' }]);
  assert.equal(r.stack[0]?.entry.label, 'New section Soccer.', 'Z can undo it too');
  toast.onAction?.('undo');
  await settle();
  assert.deepEqual(r.restores, [['Soccer', 'v1']]);
  assert.deepEqual(r.dismissed, [toast.id]);
  assert.equal(r.stack[0]?.forgotten, true, 'Z no longer offers what the toast undid');
  await r.stack[0]?.entry.undo();
  assert.equal(r.restores.length, 1, 'Z after the toast does nothing');
});

test('Z undoes an outside change through the same restore, and the toast closes', async () => {
  const r = rig();
  r.send([{ line: 'Changed section Soccer.', ref: SOCCER, undo: 'v2' }]);
  await r.stack[0]?.entry.undo();
  assert.deepEqual(r.restores, [['Soccer', 'v2']]);
  assert.deepEqual(r.dismissed, [r.toasts[0]!.id]);
  r.toasts[0]!.onAction?.('undo');
  await settle();
  assert.equal(r.restores.length, 1);
});

test('a skipped or broken outside change wears kind error, with or without Undo', () => {
  const r = rig();
  r.send([
    {
      line: 'Skipped sections/Bad name.json: a block file name uses only letters.',
      problem: true,
    },
    {
      line: 'Section Soccer has a problem, so it is skipped: invalid JSON.',
      ref: SOCCER,
      undo: 'v3',
      problem: true,
    },
  ]);
  assert.equal(r.toasts.length, 2);
  assert.equal(r.toasts[0]?.kind, 'error');
  assert.equal(r.toasts[0]?.undoable, false);
  assert.equal(r.toasts[0]?.actions, undefined);
  assert.equal(r.toasts[1]?.kind, 'error');
  assert.equal(r.toasts[1]?.undoable, true);
  assert.deepEqual(r.toasts[1]?.actions, [{ id: 'undo', label: 'Undo', keysFrom: 'app.undo' }]);
  assert.equal(r.stack.length, 1);
});

test('a change with nothing to undo is a plain line; several changes are one line each', () => {
  const r = rig();
  r.send([
    { line: 'Removed sections/Bad name.json.' },
    { line: 'Removed section Soccer.', ref: SOCCER, undo: 'v3' },
  ]);
  assert.equal(r.toasts.length, 2);
  assert.equal(r.toasts[0]?.kind, 'info');
  assert.equal(r.toasts[0]?.undoable, false);
  assert.equal(r.toasts[0]?.actions, undefined);
  assert.equal(r.toasts[1]?.kind, 'info');
  assert.equal(r.toasts[1]?.undoable, true);
  assert.equal(r.stack.length, 1);
});

test('a refused or failed Undo says so in a plain error line', async () => {
  const refused = rig(() => Promise.resolve({ ok: false, reason: 'That version is gone.' }));
  refused.send([{ line: 'New section Soccer.', ref: SOCCER, undo: 'v1' }]);
  refused.toasts[0]!.onAction?.('undo');
  await settle();
  assert.equal(refused.toasts[1]?.kind, 'error');
  assert.equal(refused.toasts[1]?.message, 'That version is gone.');

  const failed = rig(() => Promise.reject(new Error('engine gone')));
  failed.send([{ line: 'New section Soccer.', ref: SOCCER, undo: 'v1' }]);
  await failed.stack[0]?.entry.undo();
  assert.equal(failed.toasts[1]?.message, UNDO_FAILED);
});

test('after unsubscribe no line shows', () => {
  const r = rig();
  r.stop();
  r.send([{ line: 'New section Soccer.', ref: SOCCER, undo: 'v1' }]);
  assert.equal(r.toasts.length, 0);
});
