/**
 * The Undo line for block files changed outside Aplos (RETHINK.md Part 3 item 27): an editor, Finder or a coding agent
 * changed a settings block, and the core says so in one plain line with Undo ("New section Soccer. Undo"). The line
 * comes from the engine's `Blocks/changed` frame; Undo, from the toast or Z, puts back the version the loader kept in
 * `.history/`. Aplos's own writes carry no line, so Settings → Blocks' Reset and Undo do not show twice.
 */
import {
  blocksSource,
  subscribeOutsideBlockChanges,
  undoStack,
  type LocalUndo,
  type OutsideBlockChange,
  type UndoHandle,
} from '../data';
import type { BlockRef, BlockWrite } from '../screens/settings/blocks/source';
import { dismissToast, pushToast, type PushedToast } from './index';

export interface OutsideChangeDeps {
  pushToast(toast: PushedToast): string;
  dismissToast(id: string): void;
  /** Puts the change on the data layer's shared undo stack (Z). */
  pushUndoEntry(entry: LocalUndo): UndoHandle;
  /** The loader's history restore (`Blocks/restore`). */
  restore(ref: BlockRef, versionId: string): Promise<BlockWrite>;
}

export const UNDO_FAILED = 'Aplos could not undo that change. The file is as you left it.';

const SHELL_DEPS: OutsideChangeDeps = {
  pushToast,
  dismissToast,
  pushUndoEntry: entry => undoStack.push(entry),
  restore: (ref, versionId) =>
    blocksSource()?.restore(ref, versionId) ?? Promise.resolve({ ok: false, reason: UNDO_FAILED }),
};

/** Toast ids are unique for the page's life. */
let seq = 0;

async function restoreOrSay(
  deps: OutsideChangeDeps,
  id: string,
  ref: BlockRef,
  versionId: string,
): Promise<void> {
  let reason: string | undefined;
  try {
    const done = await deps.restore(ref, versionId);
    if (!done.ok) reason = done.reason;
  } catch {
    reason = UNDO_FAILED;
  }
  if (reason)
    deps.pushToast({ id: `${id}-refused`, kind: 'error', message: reason, undoable: false });
}

/** One change's line: with Undo when the loader kept a version to go back to, else the plain line alone. */
export function showOutsideChange(change: OutsideBlockChange, deps: OutsideChangeDeps): void {
  seq += 1;
  const id = `blocks-outside-${seq}`;
  const kind = change.problem ? 'error' : 'info';
  const { ref, undo } = change;
  if (!ref || !undo) {
    deps.pushToast({ id, kind, message: change.line, undoable: false });
    return;
  }
  // Whichever of Z and the toast's Undo comes first runs the restore; the other finds nothing left to do.
  let spent = false;
  const run = () => {
    if (spent) return;
    spent = true;
    deps.dismissToast(id);
    return restoreOrSay(deps, id, ref, undo);
  };
  const handle = deps.pushUndoEntry({ label: change.line, undo: run });
  deps.pushToast({
    id,
    kind,
    message: change.line,
    undoable: true,
    actions: [{ id: 'undo', label: 'Undo', keysFrom: 'app.undo' }],
    onAction: () => {
      handle.forget();
      void run();
    },
  });
}

/** Shows every outside change the engine reports; returns the unsubscribe. */
export function watchOutsideBlockChanges(
  subscribe: typeof subscribeOutsideBlockChanges = subscribeOutsideBlockChanges,
  deps: OutsideChangeDeps = SHELL_DEPS,
): () => void {
  return subscribe(changes => {
    for (const change of changes) showOutsideChange(change, deps);
  });
}
