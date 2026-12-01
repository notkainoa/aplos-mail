import { BLOCK_EXTENSION, BLOCK_FOLDERS, BLOCK_NAME, HISTORY_FOLDER, HOME_FILE } from '../folders';
import type { BlockFileKind, SettingsBlockKind } from '../types';

/** The settings kinds the loader reads, each from its own folder; panels are code and are not read here. */
export const SETTINGS_KINDS: readonly SettingsBlockKind[] = [
  'section',
  'treatment',
  'rule',
  'theme',
  'keys',
];

/** The `home` file's block name. */
export const HOME_NAME = 'home';

/** Which default each of your copies was made from (content hashes), beside the earlier versions. */
export const EDITED_FROM_FILE = `${HISTORY_FOLDER}edited-from.json`;

export interface BlockRef {
  kind: BlockFileKind;
  name: string;
}

export function isBlockName(kind: BlockFileKind, name: string): boolean {
  return kind === 'home' ? name === HOME_NAME : BLOCK_NAME.test(name);
}

/** Where a block lives under a root: `sections/Soccer.json`, or `home.json`. */
export function blockPath(ref: BlockRef): string {
  if (!isBlockName(ref.kind, ref.name)) throw new Error('not a block name');
  if (ref.kind === 'home') return HOME_FILE;
  return `${BLOCK_FOLDERS[ref.kind]}${ref.name}${BLOCK_EXTENSION}`;
}

/** The block a path names, or undefined for any other file. */
export function blockAt(path: string): BlockRef | undefined {
  if (path === HOME_FILE) return { kind: 'home', name: HOME_NAME };
  for (const kind of SETTINGS_KINDS) {
    const folder = BLOCK_FOLDERS[kind];
    if (!path.startsWith(folder) || !path.endsWith(BLOCK_EXTENSION)) continue;
    const name = path.slice(folder.length, -BLOCK_EXTENSION.length);
    return BLOCK_NAME.test(name) ? { kind, name } : undefined;
  }
  return undefined;
}

/** `20261130T200500000Z`: an ISO time with only letters and digits, so it sorts and fits a file name. */
export function stampOf(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:.]/g, '');
}

const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/;

export function msOfStamp(stamp: string): number | undefined {
  const m = STAMP.exec(stamp);
  if (!m) return undefined;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]);
}
