/**
 * The desktop host's `BlockFiles` (RETHINK.md Part 3 items 15, 21 and 22): your settings-block folder under the app's
 * userData, read, written atomically and watched. Our defaults ship inside the engine (`blocks/live/defaults.ts`), so
 * the engine reads them itself and this folder only ever overrides them.
 */
import { mkdirSync, readdirSync, statSync, watch, type Dirent, type FSWatcher } from 'node:fs';
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import {
  BlockFilesError,
  isBlockFolder,
  isBlockPath,
  type BlockFiles,
} from '@aplos/engine/blocks/loader';
import type { BlockFolders } from '@aplos/engine';
import { livePanelCommands } from '../panels/commands';

/** Your block folder: `<userData>/blocks`. */
export const blocksFolder = (dataDir: string) => join(dataDir, 'blocks');

/** Half-written files wait here, outside every kind folder, so a scan never sees one. */
const TEMP_FOLDER = '.tmp';

let temps = 0;

function pathIn(root: string, path: string): string {
  if (!isBlockPath(path)) throw new BlockFilesError('path');
  return join(root, ...path.split('/'));
}

/** The real folder holding `file` stays inside the root: no symlinked folder leads out of it. */
async function insideRoot(root: string, file: string): Promise<boolean> {
  const [base, parent] = await Promise.all([
    realpath(root),
    realpath(dirname(file)).catch(() => undefined),
  ]);
  return parent !== undefined && (parent === base || parent.startsWith(`${base}${sep}`));
}

async function readText(root: string, path: string): Promise<string | undefined> {
  const file = pathIn(root, path);
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile() || !(await insideRoot(root, file))) return undefined;
  return readFile(file, 'utf8').catch(() => undefined);
}

async function listFolder(root: string, folder: string): Promise<string[]> {
  if (!isBlockFolder(folder)) throw new BlockFilesError('path');
  const dir = folder === '' ? root : pathIn(root, folder.slice(0, -1));
  if (folder !== '' && !(await insideRoot(root, join(dir, 'x')))) return [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isFile()).map(entry => entry.name);
}

async function writeAtomic(root: string, path: string, text: string): Promise<void> {
  const file = pathIn(root, path);
  const temp = join(root, TEMP_FOLDER, `${process.pid}-${++temps}`);
  try {
    await mkdir(dirname(file), { recursive: true });
    await mkdir(dirname(temp), { recursive: true });
    if (!(await insideRoot(root, file))) throw new BlockFilesError('path');
    await writeFile(temp, text, { encoding: 'utf8', flush: true });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error instanceof BlockFilesError ? error : new BlockFilesError('io');
  }
}

async function removeFile(root: string, path: string): Promise<void> {
  const file = pathIn(root, path);
  if (!(await insideRoot(root, file).catch(() => false))) return;
  await rm(file, { force: true }).catch(() => {
    throw new BlockFilesError('io');
  });
}

/**
 * When the catch-up scans run after a watch starts. On macOS a recursive `fs.watch` is an FSEvents stream that libuv
 * starts a moment after `watch()` returns, and it reports only what changes after that: a file saved in between (an
 * editor or agent writing right at launch) would never be reported. Each scan reports what changed since the last.
 */
const CATCH_UP_MS = [250, 1_000, 3_000];

const entriesOf = (dir: string): Dirent[] => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** Each file's identity and version: a rename-into-place gives a new inode even when size and time match. */
function stampOf(file: string): string | undefined {
  try {
    const info = statSync(file, { throwIfNoEntry: false });
    return info && `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return undefined;
  }
}

/** Every file under `root` with its stamp; a folder it cannot read is skipped, and symlinks are not followed. */
function stampTree(
  root: string,
  folder = '',
  stamps = new Map<string, string>(),
): Map<string, string> {
  for (const entry of entriesOf(join(root, folder))) {
    const path = `${folder}${entry.name}`;
    if (entry.isDirectory() && path !== TEMP_FOLDER) stampTree(root, `${path}/`, stamps);
    const stamp = entry.isFile() ? stampOf(join(root, path)) : undefined;
    if (stamp) stamps.set(path, stamp);
  }
  return stamps;
}

function changedPaths(before: Map<string, string>, after: Map<string, string>): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter(path => before.get(path) !== after.get(path)).sort();
}

/** Runs the catch-up scans against the tree as it was when the watch started; returns a stop. */
function catchUp(root: string, changed: (path: string) => void): () => void {
  let stamps = stampTree(root);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (index: number, after: number) => {
    const at = CATCH_UP_MS[index];
    if (at === undefined) return;
    timer = setTimeout(() => {
      const next = stampTree(root);
      for (const path of changedPaths(stamps, next)) changed(path);
      stamps = next;
      schedule(index + 1, at);
    }, at - after);
    timer.unref();
  };
  schedule(0, 0);
  return () => clearTimeout(timer);
}

type WatchFolder = (
  root: string,
  listener: (event: string, name: string | Buffer | null) => void,
) => FSWatcher;

const watchRecursive: WatchFolder = (root, listener) => watch(root, { recursive: true }, listener);

function watchRoot(
  root: string,
  changed: (path: string) => void,
  watchFolder: WatchFolder,
): () => void {
  let watcher: FSWatcher | undefined;
  let stopCatchUp: () => void = () => undefined;
  const stop = () => {
    stopCatchUp();
    watcher?.close();
  };
  try {
    mkdirSync(root, { recursive: true });
    watcher = watchFolder(root, (_event, name) => {
      if (name) changed(String(name).split(sep).join('/'));
    });
    // A watcher that fails (the folder went away) stops quietly; the next start watches again.
    watcher.on('error', stop);
    stopCatchUp = catchUp(root, changed);
  } catch {
    stop();
    return () => undefined;
  }
  return stop;
}

/**
 * A `BlockFiles` over one folder; `readOnly` refuses every write and remove. `watchFolder` stands in for the recursive
 * `fs.watch` in tests.
 */
export function nodeBlockFiles(
  root: string,
  options: { readOnly?: boolean; watchFolder?: WatchFolder } = {},
): BlockFiles {
  const writable = () => {
    if (options.readOnly) throw new BlockFilesError('readOnly');
  };
  return {
    list: folder => listFolder(root, folder),
    read: path => readText(root, path),
    async write(path, text) {
      writable();
      await writeAtomic(root, path, text);
    },
    async remove(path) {
      writable();
      await removeFile(root, path);
    },
    watch: changed => watchRoot(root, changed, options.watchFolder ?? watchRecursive),
  };
}

/**
 * The host port: your folder under userData; the defaults are the engine's own. A keys file may also name the commands
 * of the panels you added (`<userData>/panels`), so a panel added or revoked rechecks the keys files.
 */
export function hostBlockFolders(dataDir: string): BlockFolders {
  const files = nodeBlockFiles(blocksFolder(dataDir));
  const panels = livePanelCommands(join(dataDir, 'panels'));
  const watchBoth: BlockFiles['watch'] = changed => {
    const stopFiles = files.watch(changed);
    const stopPanels = panels.watch(() => changed('keys/'));
    return () => {
      stopFiles();
      stopPanels();
    };
  };
  return { user: { ...files, watch: watchBoth }, commands: panels.commands };
}
