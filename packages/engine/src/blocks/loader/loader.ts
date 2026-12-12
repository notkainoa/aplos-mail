/**
 * The block loader (RETHINK.md Part 3 items 15, 21, 22, 27 and 28). It reads your data folder and our read-only
 * defaults, checks every file, keeps an earlier version of each file it sees change, and reports every change, by
 * Aplos or by anyone else (an agent, an editor), as one plain line with Undo.
 */
import type { Clock } from '../../ports/time';
import type { CommandRegistry } from '../check/commands';
import { HISTORY_FOLDER } from '../folders';
import type { BlockFiles } from './files';
import { contentHash } from './hash';
import { keepVersion, historyEntry, listHistory, readVersion, type HistoryEntry } from './history';
import {
  badNameGoneLine,
  badNameLine,
  changeLine,
  editLine,
  readableLine,
  unreadableLine,
  type ChangeLine,
} from './lines';
import { blockAt, blockPath, EDITED_FROM_FILE, type BlockRef } from './paths';
import { scanRoot, type Scan } from './scan';
import { checkBlockContent } from './content-check';
import { buildSet, type BlockSet } from './set';

export interface BlockLoaderOptions {
  /** Your data folder: read, written and watched. */
  user: BlockFiles;
  /** Our defaults, shipped inside the app: only ever read. */
  defaults: BlockFiles;
  clock: Pick<Clock, 'now'>;
  /** Every command a keys file may name. Default: the core registry; panels add theirs. */
  commands?: CommandRegistry;
  /** Every change, whoever made it, with the set it produced; `outside` when the watcher found it, not a call here. */
  onChange?: (lines: readonly ChangeLine[], set: BlockSet, outside: boolean) => void;
}

export interface BlockLoader {
  current(): BlockSet;
  /** Rescans your folder; a file someone else changed comes back as a line. The watcher calls it too. */
  refresh(): Promise<ChangeLine[]>;
  /** Writes your file (checked or not: a broken one is skipped and named, like any other). */
  save(ref: BlockRef, text: string): Promise<ChangeLine | undefined>;
  remove(ref: BlockRef): Promise<ChangeLine | undefined>;
  /** "Edit" on one of ours: copies it into your folder. Undefined when you already have a copy. */
  edit(ref: BlockRef): Promise<ChangeLine | undefined>;
  /** "Reset to default": deletes your copy of one of ours. */
  reset(ref: BlockRef): Promise<ChangeLine | undefined>;
  /** Keeps your copy of one of ours and clears "Aplos updated the original" until ours changes again. */
  keepMine(ref: BlockRef): Promise<void>;
  /** Puts back the version a history entry kept (the `undo` of a line). Undo is a change too, so it can be undone. */
  undo(id: string): Promise<ChangeLine | undefined>;
  /**
   * Undo only while your file still reads `expect` (`undefined`: no file), checked in the same step as the write, so no
   * other change through the loader (a Settings reset) can slip in between. Otherwise the file is left alone.
   */
  undo(id: string, guard: UndoGuard): Promise<ChangeLine | ChangedMeanwhile | undefined>;
  history(ref: BlockRef): Promise<HistoryEntry[]>;
  /** Our default's text, to compare with your copy. */
  original(ref: BlockRef): Promise<string | undefined>;
  /** Stops watching and waits for any refresh or change still running. */
  close(): Promise<void>;
}

export interface UndoGuard {
  expect: string | undefined;
}

/** What a guarded undo returns when the file no longer reads what it expected. */
export interface ChangedMeanwhile {
  changedMeanwhile: true;
}

const CHANGED_MEANWHILE: ChangedMeanwhile = { changedMeanwhile: true };

interface State {
  user: Scan;
  defaults: Scan;
  editedFrom: Map<string, string>;
  set: BlockSet;
}

async function readEditedFrom(files: BlockFiles): Promise<Map<string, string>> {
  try {
    const parsed = JSON.parse((await files.read(EDITED_FROM_FILE)) ?? '{}') as unknown;
    const entries = Object.entries(parsed as Record<string, unknown>);
    return new Map(entries.filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return new Map();
  }
}

/**
 * Keeps which default each of your copies was made from: a copy first seen (written by "Edit", an agent or an
 * editor) records our version at that moment; a copy that is gone drops its entry.
 */
async function syncEditedFrom(state: State, files: BlockFiles): Promise<void> {
  let changed = false;
  for (const path of state.editedFrom.keys()) {
    if (state.user.texts.has(path) || state.user.unreadable.has(path)) continue;
    state.editedFrom.delete(path);
    changed = true;
  }
  for (const path of state.user.texts.keys()) {
    const ours = state.defaults.texts.get(path);
    if (ours === undefined || state.editedFrom.has(path)) continue;
    state.editedFrom.set(path, await contentHash(ours));
    changed = true;
  }
  if (changed) await writeEditedFrom(state, files);
}

function writeEditedFrom(state: State, files: BlockFiles): Promise<void> {
  const text = `${JSON.stringify(Object.fromEntries(state.editedFrom), null, 2)}\n`;
  return files.write(EDITED_FROM_FILE, text);
}

function problemOf(
  ref: BlockRef,
  text: string | undefined,
  commands: CommandRegistry | undefined,
): string | undefined {
  if (text === undefined) return undefined;
  const check = checkBlockContent(ref.kind, text, commands);
  return check.ok ? undefined : check.reason;
}

/** Which files are in use and which are skipped, and why. */
function shapeOf(set: BlockSet): string {
  const used = set.blocks.map(block => `${block.source}:${block.path}`);
  const skipped = set.skipped.map(skip => `${skip.source}:${skip.path}:${skip.reason}`);
  return JSON.stringify([used, skipped]);
}

function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

export async function openBlockLoader(options: BlockLoaderOptions): Promise<BlockLoader> {
  const { user, defaults, clock } = options;
  const serial = serialQueue();
  // Watch before the first scan, so a file saved while the loader opens is refreshed once it has.
  let changedWhileOpening = false;
  let noticed = () => {
    changedWhileOpening = true;
  };
  const stop = user.watch(path => {
    if (!path.startsWith(HISTORY_FOLDER)) noticed();
  });
  const opening = <T>(work: Promise<T>) =>
    work.catch((error: unknown) => {
      stop();
      throw error;
    });
  const first = await opening(scanRoot(user));
  const ours = await opening(scanRoot(defaults));
  const state: State = {
    user: first,
    defaults: ours,
    editedFrom: await opening(readEditedFrom(user)),
    set: { blocks: [], skipped: [] },
  };

  let opened = false;
  /** `outside`: the lines are changes the watcher found, made by someone other than this loader. */
  async function rebuild(lines: ChangeLine[], outside = false): Promise<ChangeLine[]> {
    await syncEditedFrom(state, user);
    const before = shapeOf(state.set);
    state.set = await buildSet(state.user, state.defaults, state.editedFrom, options.commands);
    // A live `commands` map can change with no file changing (a panel added or revoked): a keys file then loads or is
    // skipped, and that is a change too.
    const reshaped = opened && shapeOf(state.set) !== before;
    if (lines.length > 0 || reshaped) options.onChange?.(lines, state.set, outside);
    return lines;
  }

  /** What is on disk now, so a change nobody has told us about yet is the version kept, not the last scan. */
  function onDisk(path: string): Promise<string | undefined> {
    return user.read(path).catch(() => state.user.texts.get(path));
  }

  async function apply(
    ref: BlockRef,
    after: string | undefined,
    line?: string,
  ): Promise<ChangeLine | undefined> {
    return replace(ref, await onDisk(blockPath(ref)), after, line);
  }

  /** Replaces `before`, the text just read from disk, with `after`. */
  async function replace(
    ref: BlockRef,
    before: string | undefined,
    after: string | undefined,
    line?: string,
  ): Promise<ChangeLine | undefined> {
    const path = blockPath(ref);
    const unreadable = before === undefined && state.user.unreadable.has(path);
    if (before === after && !unreadable) return undefined;
    // A file Aplos cannot read cannot be kept, so its change has no Undo (an `.absent` entry would not bring it back).
    const undo = unreadable ? undefined : await keepVersion(user, ref, before, clock.now());
    if (after === undefined) {
      state.user.texts.delete(path);
      await user.remove(path);
    } else {
      state.user.texts.set(path, after);
      await user.write(path, after);
    }
    state.user.unreadable.delete(path);
    const hasDefault = state.defaults.texts.has(path);
    const problem = problemOf(ref, after, options.commands);
    const text =
      line ??
      changeLine(ref, {
        before,
        after,
        hasDefault,
        problem,
      });
    const isProblem = after !== undefined && problem !== undefined;
    const [change] = await rebuild([
      { path, ref, line: text, undo, ...(isProblem ? { problem: true } : {}) },
    ]);
    return change;
  }

  async function noticeOne(path: string, before: string | undefined, after: string | undefined) {
    const ref = blockAt(path);
    if (!ref) return undefined;
    const undo = await keepVersion(user, ref, before, clock.now());
    const hasDefault = state.defaults.texts.has(path);
    const problem = problemOf(ref, after, options.commands);
    const isProblem = after !== undefined && problem !== undefined;
    return {
      path,
      ref,
      undo,
      ...(isProblem ? { problem: true } : {}),
      line: changeLine(ref, {
        before,
        after,
        hasDefault,
        problem,
      }),
    };
  }

  function removedLine(ref: BlockRef, path: string): string {
    const hasDefault = state.defaults.texts.has(path);
    return changeLine(ref, { before: undefined, after: undefined, hasDefault });
  }

  /** A file that stops (or starts again) being readable changes what loads, so it gets a line too; no Undo. */
  function readabilityLines(next: Scan): ChangeLine[] {
    const lines: ChangeLine[] = [];
    const paths = new Set([...state.user.unreadable, ...next.unreadable]);
    for (const path of [...paths].sort()) {
      const ref = blockAt(path);
      const was = state.user.unreadable.has(path);
      const now = next.unreadable.has(path);
      if (!ref || was === now) continue;
      const before = state.user.texts.get(path);
      if (now) lines.push({ path, ref, line: unreadableLine(ref), problem: true });
      else if (next.texts.has(path) && before === next.texts.get(path))
        lines.push({ path, ref, line: readableLine(ref) });
      else if (!next.texts.has(path) && before === undefined)
        lines.push({ path, ref, line: removedLine(ref, path) });
    }
    return lines;
  }

  async function refreshNow(): Promise<ChangeLine[]> {
    const next = await scanRoot(user);
    const lines: ChangeLine[] = [];
    const paths = new Set([...state.user.texts.keys(), ...next.texts.keys()]);
    for (const path of [...paths].sort()) {
      if (next.unreadable.has(path)) continue;
      const before = state.user.texts.get(path);
      const after = next.texts.get(path);
      if (before === after) continue;
      const change = await noticeOne(path, before, after);
      if (change) lines.push(change);
    }
    for (const path of [...next.badNames].sort()) {
      if (state.user.badNames.has(path)) continue;
      const slash = path.indexOf('/');
      lines.push({
        path,
        line: badNameLine(path.slice(0, slash + 1), path.slice(slash + 1)),
        problem: true,
      });
    }
    for (const path of [...state.user.badNames].sort())
      if (!next.badNames.has(path)) lines.push({ path, line: badNameGoneLine(path) });
    lines.push(...readabilityLines(next));
    for (const path of next.unreadable) {
      const known = state.user.texts.get(path);
      if (known !== undefined) next.texts.set(path, known);
    }
    state.user = next;
    return rebuild(lines, true);
  }

  let refreshQueued = false;
  let closed = false;
  function scheduleRefresh() {
    if (refreshQueued || closed) return;
    refreshQueued = true;
    void serial(() => {
      refreshQueued = false;
      return refreshNow();
    }).catch(() => undefined);
  }

  function undo(id: string): Promise<ChangeLine | undefined>;
  function undo(id: string, guard: UndoGuard): Promise<ChangeLine | ChangedMeanwhile | undefined>;
  function undo(id: string, guard?: UndoGuard) {
    return serial(async () => {
      const entry = historyEntry(id);
      if (!entry) throw new Error('not an earlier version');
      const kept = await readVersion(user, entry);
      const before = await onDisk(blockPath(entry.ref));
      if (guard && before !== guard.expect) return CHANGED_MEANWHILE;
      return replace(entry.ref, before, kept);
    });
  }

  await opening(rebuild([]));
  opened = true;
  noticed = scheduleRefresh;
  if (changedWhileOpening) scheduleRefresh();

  return {
    current: () => state.set,
    refresh: () => serial(refreshNow),
    save: (ref, text) => serial(() => apply(ref, text)),
    remove: ref => serial(() => apply(ref, undefined)),
    edit: ref =>
      serial(async () => {
        const path = blockPath(ref);
        const text = state.defaults.texts.get(path);
        if (text === undefined) throw new Error('there is no default with that name');
        if (state.user.texts.has(path)) return undefined;
        return apply(ref, text, editLine(ref));
      }),
    reset: ref =>
      serial(() => {
        if (!state.defaults.texts.has(blockPath(ref)))
          throw new Error('there is no default with that name');
        return apply(ref, undefined);
      }),
    keepMine: ref =>
      serial(async () => {
        const path = blockPath(ref);
        const ours = state.defaults.texts.get(path);
        if (ours === undefined || !state.user.texts.has(path))
          throw new Error('there is no default with that name');
        state.editedFrom.set(path, await contentHash(ours));
        await writeEditedFrom(state, user);
        await rebuild([]);
        options.onChange?.([], state.set, false);
      }),
    undo,
    history: ref => serial(() => listHistory(user, ref)),
    original: ref => Promise.resolve(state.defaults.texts.get(blockPath(ref))),
    close: async () => {
      closed = true;
      stop();
      await serial(() => Promise.resolve());
    },
  };
}
