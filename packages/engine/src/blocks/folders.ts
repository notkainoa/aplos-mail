import type { BlockKind } from './types';

/** One folder per kind in Aplos's data folder (RETHINK.md Part 3 item 21). */
export const BLOCK_FOLDERS: Readonly<Record<BlockKind, string>> = {
  section: 'sections/',
  treatment: 'treatments/',
  rule: 'rules/',
  theme: 'themes/',
  keys: 'keys/',
  panel: 'panels/',
};

/** Timestamped copies of earlier versions; undo copies one back (item 22). */
export const HISTORY_FOLDER = '.history/';

/** The order of sections on Home (item 23), beside the kind folders. */
export const HOME_FILE = 'home.json';

export const BLOCK_EXTENSION = '.json';

/** A block's name is its file name without `.json`; the same pattern names sections in the `home` file. */
export const BLOCK_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
