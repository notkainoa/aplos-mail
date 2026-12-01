/**
 * Turns the two roots into what Home and Settings use (RETHINK.md Part 3 items 15 and 28): a file of yours replaces
 * our default with the same name; a broken file is skipped with a plain reason and our default (if any) stays in use,
 * so Home never breaks.
 */
import type { BlockFile } from '../types';
import { contentHash } from './hash';
import { blockAt, type BlockRef } from './paths';
import type { Scan } from './scan';
import type { CommandRegistry } from '../check/commands';
import { checkBlockContent } from './content-check';
import { BAD_NAME } from './lines';

export type BlockSource = 'default' | 'user';

export interface LoadedBlock {
  file: BlockFile;
  source: BlockSource;
  path: string;
  hash: string;
  /** "You edited a default": your file replaces one of ours. */
  editedDefault: boolean;
  /** "Aplos updated the original": ours changed since your copy was made (or first seen). */
  originalUpdated: boolean;
}

export interface SkippedBlock {
  /** Undefined when the file name cannot be a block's. */
  ref?: BlockRef;
  path: string;
  source: BlockSource;
  reason: string;
}

export interface BlockSet {
  blocks: LoadedBlock[];
  skipped: SkippedBlock[];
}

export const UNREADABLE = 'Aplos could not read this file.';

interface Side {
  path: string;
  source: BlockSource;
  text: string;
}

async function load(
  ref: BlockRef,
  side: Side,
  commands: CommandRegistry | undefined,
): Promise<LoadedBlock | SkippedBlock> {
  const check = checkBlockContent(ref.kind, side.text, commands);
  if (!check.ok) return { ref, path: side.path, source: side.source, reason: check.reason };
  const file = { kind: ref.kind, name: ref.name, block: check.block } as BlockFile;
  const hash = await contentHash(side.text);
  return {
    file,
    source: side.source,
    path: side.path,
    hash,
    editedDefault: false,
    originalUpdated: false,
  };
}

const isLoaded = (entry: LoadedBlock | SkippedBlock): entry is LoadedBlock => 'file' in entry;

async function resolveOne(
  path: string,
  user: Scan,
  defaults: Scan,
  editedFrom: ReadonlyMap<string, string>,
  set: BlockSet,
  commands: CommandRegistry | undefined,
) {
  const ref = blockAt(path);
  if (!ref) return;
  // Text kept from an earlier scan is only for change lines; a file that cannot be read now is not used.
  const mine = user.unreadable.has(path) ? undefined : user.texts.get(path);
  const ours = defaults.texts.get(path);
  if (user.unreadable.has(path))
    set.skipped.push({ ref, path, source: 'user', reason: UNREADABLE });
  if (defaults.unreadable.has(path))
    set.skipped.push({ ref, path, source: 'default', reason: UNREADABLE });
  const first =
    mine === undefined
      ? undefined
      : await load(ref, { path, source: 'user', text: mine }, commands);
  if (first && isLoaded(first)) {
    const base = editedFrom.get(path);
    const oursHash = ours === undefined ? undefined : await contentHash(ours);
    first.editedDefault = ours !== undefined;
    first.originalUpdated = oursHash !== undefined && base !== undefined && base !== oursHash;
    set.blocks.push(first);
    return;
  }
  if (first) set.skipped.push(first);
  const fallback =
    ours === undefined
      ? undefined
      : await load(ref, { path, source: 'default', text: ours }, commands);
  if (!fallback) return;
  if (isLoaded(fallback)) set.blocks.push(fallback);
  else set.skipped.push(fallback);
}

export async function buildSet(
  user: Scan,
  defaults: Scan,
  editedFrom: ReadonlyMap<string, string>,
  commands?: CommandRegistry,
): Promise<BlockSet> {
  const set: BlockSet = { blocks: [], skipped: [] };
  const paths = new Set([
    ...user.texts.keys(),
    ...user.unreadable,
    ...defaults.texts.keys(),
    ...defaults.unreadable,
  ]);
  for (const path of [...paths].sort())
    await resolveOne(path, user, defaults, editedFrom, set, commands);
  for (const path of [...user.badNames].sort())
    set.skipped.push({ path, source: 'user', reason: badReason() });
  for (const path of [...defaults.badNames].sort())
    set.skipped.push({ path, source: 'default', reason: badReason() });
  return set;
}

function badReason(): string {
  return `${BAD_NAME.charAt(0).toUpperCase()}${BAD_NAME.slice(1)}`;
}
