/**
 * The host's view of one folder of block files (RETHINK.md Part 3 items 15, 21 and 22). The engine has no file system
 * of its own, so the host hands it one `BlockFiles` for the user's data folder and one, read-only, for the defaults
 * that ship inside the app. Host wiring (`apps/desktop/src/host`) comes later; the Node version the tests use is in
 * `packages/engine/tests/blocks/node-files.ts`.
 * Rules:
 * - Every path is relative to the root, uses `/`, and passes `isBlockPath`. An implementation checks it again before
 *   it touches the disk and refuses anything else (`BlockFilesError('path')`); it never follows a symlink out of the
 *   root.
 * - `list` names the plain files directly in one folder (`sections/`, or `` for the root), never sub-folders; a missing
 *   folder is an empty list.
 * - `read` is `undefined` for a missing, unreadable or non-file path, never an error.
 * - `write` is atomic (a reader sees the old text or the new, never half) and creates the parent folders.
 * - `remove` is idempotent.
 * - `watch` calls `changed` with the path of a file that someone (Aplos, an agent, an editor) added, changed or
 *   removed under the root, as soon as it can. Events may be late, repeated or merged; the loader rescans on each, so
 *   a path is only a hint. It answers a function that stops watching.
 */
export interface BlockFiles {
  list(folder: string): Promise<string[]>;
  read(path: string): Promise<string | undefined>;
  write(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  watch(changed: (path: string) => void): () => void;
}

/** Why a `BlockFiles` refused. A reason code only: never a path or an OS error text. */
export type BlockFilesRefusal = 'path' | 'readOnly' | 'io';

export class BlockFilesError extends Error {
  constructor(readonly reason: BlockFilesRefusal) {
    super(`block files refused: ${reason}`);
    this.name = 'BlockFilesError';
  }
}

const SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;

/** A relative path of plain segments: no `..`, no `.`, no empty segment, no leading `/` and no `\`. */
export function isBlockPath(path: string): boolean {
  if (path.length === 0 || path.length > 512) return false;
  return path.split('/').every(part => SEGMENT.test(part) && part !== '.' && part !== '..');
}

/** A folder for `list`: `` for the root, else a block path ending in `/`. */
export function isBlockFolder(folder: string): boolean {
  return folder === '' || (folder.endsWith('/') && isBlockPath(folder.slice(0, -1)));
}
