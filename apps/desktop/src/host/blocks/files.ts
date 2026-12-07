/**
 * The desktop host's `BlockFiles` (RETHINK.md Part 3 items 15, 21 and 22): your settings-block folder under the app's
 * userData, read, written atomically and watched. Our defaults ship inside the engine (`blocks/live/defaults.ts`), so
 * the engine reads them itself and this folder only ever overrides them.
 */
import { mkdirSync, watch, type FSWatcher } from 'node:fs';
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

function watchRoot(root: string, changed: (path: string) => void): () => void {
  let watcher: FSWatcher | undefined;
  try {
    mkdirSync(root, { recursive: true });
    watcher = watch(root, { recursive: true }, (_event, name) => {
      if (name) changed(String(name).split(sep).join('/'));
    });
    // A watcher that fails (the folder went away) stops quietly; the next start watches again.
    watcher.on('error', () => watcher?.close());
  } catch {
    return () => undefined;
  }
  return () => watcher?.close();
}

/** A `BlockFiles` over one folder; `readOnly` refuses every write and remove. */
export function nodeBlockFiles(root: string, options: { readOnly?: boolean } = {}): BlockFiles {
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
    watch: changed => watchRoot(root, changed),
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
