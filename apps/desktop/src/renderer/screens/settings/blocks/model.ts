/**
 * Settings → Blocks as plain data: how each block is named and grouped, and the screen's own copy of a change it has
 * already drawn while the engine confirms it (DESIGN.md §5 rules 1 and 11). Nothing here touches the DOM.
 */
import type {
  BlockEntry,
  BlockFileKind,
  BlockKind,
  BlockRef,
  BlockVersion,
  BlocksSnapshot,
  BrokenBlock,
} from './source';

/** The kinds in the order Settings lists them, with each group's label. */
export const BLOCK_GROUPS: readonly { readonly kind: BlockKind; readonly label: string }[] = [
  { kind: 'section', label: 'Sections' },
  { kind: 'treatment', label: 'Treatments' },
  { kind: 'rule', label: 'Rules' },
  { kind: 'theme', label: 'Themes' },
  { kind: 'keys', label: 'Keys' },
];

const FOLDERS: Readonly<Record<BlockKind, string>> = {
  section: 'sections/',
  treatment: 'treatments/',
  rule: 'rules/',
  theme: 'themes/',
  keys: 'keys/',
};

/** The file's path in the data folder: `rules/shop.json`, or `home.json`. */
export function filePath(ref: BlockRef): string {
  if (ref.kind === 'home') return 'home.json';
  return `${FOLDERS[ref.kind]}${ref.name}.json`;
}

export const refKey = (ref: BlockRef): string => `${ref.kind}:${ref.name}`;

export const sameRef = (a: BlockRef, b: BlockRef): boolean =>
  a.kind === b.kind && a.name === b.name;

/** What a row is called: a section's heading, else its file name. */
export function blockLabel(ref: BlockRef & { readonly title?: string }): string {
  return ref.title ?? ref.name;
}

const ORIGIN_TAGS: Readonly<Record<BlockEntry['origin'], string>> = {
  ours: 'Default',
  yours: 'Yours',
  edited: 'Edited',
};

export const originTag = (entry: BlockEntry): string => ORIGIN_TAGS[entry.origin];

/** Reset deletes your copy, so it is offered only where one of ours would run instead (item 28). */
export const canReset = (block: BlockEntry | BrokenBlock): boolean =>
  'origin' in block ? block.origin === 'edited' : block.fallback === 'ours';

export const UPDATED_LINE = 'Aplos updated the original. Reset to get the update.';
export const SKIPPED_LINE = 'Aplos skipped these files. Home keeps working without them.';

/** The blocks of one kind, by name, so a redraw never reorders them. */
export function blocksOf(snapshot: BlocksSnapshot, kind: BlockKind): readonly BlockEntry[] {
  return snapshot.blocks
    .filter(b => b.kind === kind)
    .sort((a, b) => blockLabel(a).localeCompare(blockLabel(b)));
}

/** A change drawn before the engine confirms it. */
export type Optimistic =
  | { readonly op: 'reset'; readonly ref: BlockRef }
  | { readonly op: 'restore'; readonly ref: BlockRef; readonly version: BlockVersion }
  /** Undo of a confirmed write: puts back the copy that write kept. */
  | { readonly op: 'undo'; readonly ref: BlockRef; readonly versionId: string };

function resetEntry(entry: BlockEntry): BlockEntry {
  return { ...entry, origin: 'ours', originalUpdated: false, versions: entry.versions + 1 };
}

function restoreEntry(entry: BlockEntry, version: BlockVersion | undefined): BlockEntry {
  return {
    ...entry,
    origin: entry.origin === 'yours' ? 'yours' : 'edited',
    summary: version?.summary ?? entry.summary,
    originalUpdated: false,
  };
}

function applyOne(snapshot: BlocksSnapshot, change: Optimistic): BlocksSnapshot {
  const broken = snapshot.broken.filter(b => !sameRef(b, change.ref));
  const blocks = snapshot.blocks.map(entry => {
    if (!sameRef(entry, change.ref)) return entry;
    if (change.op === 'reset') return resetEntry(entry);
    return restoreEntry(entry, change.op === 'restore' ? change.version : undefined);
  });
  return { blocks, broken };
}

/** The snapshot as drawn: the engine's, with every change still waiting on its answer laid over it. */
export function applyPending(
  snapshot: BlocksSnapshot,
  pending: readonly Optimistic[],
): BlocksSnapshot {
  return pending.reduce(applyOne, snapshot);
}

const SAVED_AT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** "Nov 30, 4:12 PM". */
export const savedAtLabel = (ms: number): string => SAVED_AT.format(ms);

/** The confirmed line, with Undo beside it. */
export function doneLine(change: Optimistic, label: string): string {
  if (change.op === 'reset') return `${label} is back to the default`;
  if (change.op === 'undo') return `${label} is back to how it was`;
  return `${label} is back to the version from ${savedAtLabel(change.version.savedAt)}`;
}

/** The op phrase for "Couldn't <op>." when the engine gave no sentence. */
export function opPhrase(change: Optimistic, label: string): string {
  if (change.op === 'undo') return `undo the change to ${label}`;
  return `${change.op} ${label}`;
}

/** The history button's name for one file. */
export const historyLabel = (kind: BlockFileKind, label: string): string =>
  kind === 'home' ? 'History of the Home order' : `History of ${label}`;
