/**
 * Settings → Blocks' state and writes, outside React so the tests drive it with the fake source. A write draws at
 * once, the engine confirms or refuses, a refusal puts the row back with its reason and Retry, and a confirmed write
 * offers Undo from the copy it kept in `.history/` (RETHINK.md Part 3 item 22, DESIGN.md §5 rules 1 and 11).
 */
import {
  applyPending,
  blockLabel,
  doneLine,
  opPhrase,
  refKey,
  sameRef,
  type Optimistic,
} from './model';
import type { BlockRef, BlockVersion, BlocksSnapshot, BlocksSource, BlockWrite } from './source';

/** The core's Undo line, drawn above Settings (and above any panel frame). */
export interface BlocksHost {
  undoLine(message: string, undo: () => void): void;
}

export interface BlockFailure {
  readonly reason: string;
  readonly retry: () => void;
}

export interface HistoryView {
  readonly ref: BlockRef;
  readonly label: string;
  /** Undefined while it loads. */
  readonly versions?: readonly BlockVersion[];
  readonly error?: string;
}

export interface BlocksState {
  /** Undefined until the first read answers. */
  readonly snapshot?: BlocksSnapshot;
  readonly readError?: string;
  readonly failures: Readonly<Record<string, BlockFailure>>;
  readonly history: HistoryView | null;
}

export interface BlocksController {
  getState(): BlocksState;
  subscribe(listener: () => void): () => void;
  load(): Promise<void>;
  reset(ref: BlockRef): Promise<void>;
  restore(ref: BlockRef, version: BlockVersion): Promise<void>;
  openHistory(ref: BlockRef): Promise<void>;
  closeHistory(): void;
  /** Stops listening to the source; `load` starts again (React's strict mode mounts twice). */
  dispose(): void;
}

const READ_FAILED = 'Couldn’t read your blocks. Home keeps working with the last ones it loaded.';
const HISTORY_FAILED = 'Couldn’t read this file’s history. Nothing changed.';

export function createBlocksController(source: BlocksSource, host: BlocksHost): BlocksController {
  let base: BlocksSnapshot | undefined;
  let pending: readonly Optimistic[] = [];
  let state: BlocksState = { failures: {}, history: null };
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | undefined;

  const set = (patch: Partial<BlocksState>): void => {
    const next = { ...state, ...patch };
    state = { ...next, snapshot: base ? applyPending(base, pending) : undefined };
    listeners.forEach(listener => listener());
  };

  const setFailure = (ref: BlockRef, failure: BlockFailure | null): void => {
    const failures = { ...state.failures };
    if (failure) failures[refKey(ref)] = failure;
    else delete failures[refKey(ref)];
    set({ failures });
  };

  const labelOf = (ref: BlockRef): string => {
    const entry = base?.blocks.find(b => sameRef(b, ref));
    return blockLabel(entry ?? ref);
  };

  const accept = (snapshot: BlocksSnapshot): void => {
    base = snapshot;
    set({ readError: undefined });
  };

  const load = async (): Promise<void> => {
    unsubscribe ??= source.subscribe(accept);
    try {
      accept(await source.read());
    } catch {
      set({ readError: READ_FAILED });
    }
  };

  const write = async (change: Optimistic, run: () => Promise<BlockWrite>): Promise<void> => {
    const label = labelOf(change.ref);
    pending = [...pending, change];
    setFailure(change.ref, null);
    let answer: BlockWrite;
    try {
      answer = await run();
    } catch {
      answer = { ok: false, reason: `Couldn’t ${opPhrase(change, label)}. Nothing changed.` };
    }
    if (answer.ok) {
      try {
        base = await source.read();
      } catch {
        // The write landed; the next file change brings the snapshot.
      }
    }
    pending = pending.filter(p => p !== change);
    if (!answer.ok) {
      const reason = answer.reason;
      setFailure(change.ref, { reason, retry: () => void write(change, run) });
      return;
    }
    set({});
    const kept = answer.kept;
    if (kept !== undefined) {
      host.undoLine(doneLine(change, label), () => void restoreById(change.ref, kept));
    }
  };

  const restoreById = (ref: BlockRef, versionId: string): Promise<void> =>
    write({ op: 'undo', ref, versionId }, () => source.restore(ref, versionId));

  const openHistory = async (ref: BlockRef): Promise<void> => {
    const view: HistoryView = { ref, label: labelOf(ref) };
    set({ history: view });
    try {
      const versions = await source.history(ref);
      if (state.history === null || !sameRef(state.history.ref, ref)) return;
      set({ history: { ...view, versions } });
    } catch {
      set({ history: { ...view, versions: [], error: HISTORY_FAILED } });
    }
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    reset: ref => write({ op: 'reset', ref }, () => source.reset(ref)),
    restore(ref, version) {
      set({ history: null });
      return write({ op: 'restore', ref, version }, () => source.restore(ref, version.id));
    },
    openHistory,
    closeHistory: () => set({ history: null }),
    dispose() {
      unsubscribe?.();
      unsubscribe = undefined;
    },
  };
}
