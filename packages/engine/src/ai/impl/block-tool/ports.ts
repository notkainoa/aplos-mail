import type { BlockFile, BlockFileKind } from '../../../blocks/types';

/*
 * Stand-ins for the block loader's ports (eng-blocks, track B2), which are not on `next` yet: `BlockFiles` will come
 * from `blocks/loader/files.ts` and `checkBlock` from `blocks/loader/schema-check.ts`. They keep the loader's
 * shapes, so switching is an import change here and nothing else.
 */

/** Files under one root (Aplos's data folder), by `/`-separated relative path such as `sections/soccer.json`. */
export interface BlockFiles {
  /** File names directly in `folder` (such as `sections/`); empty when the folder does not exist. */
  list(folder: string): Promise<string[]>;
  /** The file's text, or `null` when there is none. */
  read(path: string): Promise<string | null>;
  /** Writes the whole file at once (a reader never sees half of it), making folders as needed. */
  write(path: string, text: string): Promise<void>;
  /** Removes the file; no error when it is already gone. */
  remove(path: string): Promise<void>;
  /** Calls `onChange` with each changed path; returns the stop function. */
  watch(onChange: (path: string) => void): () => void;
}

export type BlockCheck = { ok: true; block: BlockFile['block'] } | { ok: false; reason: string };

/** The schema check: a file's text for one kind, valid or refused with a plain reason. */
export type CheckBlock = (kind: BlockFileKind, json: string) => BlockCheck;
