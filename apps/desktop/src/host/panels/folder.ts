/**
 * The panels folder's plain file helpers, shared by main's store and the engine process's command list. No contract
 * schemas here: the engine process bundles this file and must stay small.
 */
import { mkdirSync, watch, type FSWatcher } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';

export const MANIFEST_FILE = 'manifest.json';
export const GRANTS_FILE = '.grants.json';
export const MAX_MANIFEST = 64 * 1024;
export const MAX_GRANTS = 1024 * 1024;

/** A small regular file's JSON, or undefined (missing, a link, too big, not JSON). */
export async function readJson(file: string, max: number): Promise<unknown> {
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile() || info.size > max) return undefined;
  const text = await readFile(file, 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Calls `changed` (debounced) on any change under `root`; returns a stop. */
export function watchFolder(root: string, changed: () => void, delayMs: number): () => void {
  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(changed, delayMs);
  };
  try {
    mkdirSync(root, { recursive: true });
    watcher = watch(root, { recursive: true }, soon);
    watcher.on('error', () => watcher?.close());
  } catch {
    return () => undefined;
  }
  return () => {
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
}
