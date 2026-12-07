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
export const BLOCK_GROUPS: readonly {
  readonly kind: BlockKind;
  readonly label: string;
  /** The group's palette anchor in Settings → Blocks. */
  readonly anchor: string;
}[] = [
  { kind: 'section', label: 'Sections', anchor: 'sections' },
  { kind: 'treatment', label: 'Treatments', anchor: 'treatments' },
  { kind: 'rule', label: 'Rules', anchor: 'rules' },
  { kind: 'theme', label: 'Themes', anchor: 'themes' },
  { kind: 'keys', label: 'Keys', anchor: 'keys' },
];

/** The skipped files' palette anchor. */
export const SKIPPED_ANCHOR = 'skipped';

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

export const UPDATED_LINE = 'Aplos updated the original. Compare to see what changed.';
export const SKIPPED_LINE = 'Aplos skipped these files. Home keeps working without them.';

/** The blocks of one kind, by name, so a redraw never reorders them. */
export function blocksOf(snapshot: BlocksSnapshot, kind: BlockKind): readonly BlockEntry[] {
  return snapshot.blocks
    .filter(b => b.kind === kind)
    .sort((a, b) => blockLabel(a).localeCompare(blockLabel(b)));
}

/** Our theme, the one that runs when you pick none or yours does not load. */
export const PAPER_THEME = 'paper';

/** The theme in use: your pick (`appearance.theme`) when it loads, else Paper. */
export function themeInUse(snapshot: BlocksSnapshot, chosen: string | null): string {
  const loads = snapshot.blocks.some(b => b.kind === 'theme' && b.name === chosen);
  return chosen && loads ? chosen : PAPER_THEME;
}

/** `appearance.theme` for a theme row: Paper is no pick. */
export const themeChoice = (name: string): string | null => (name === PAPER_THEME ? null : name);

export const THEME_IN_USE = 'In use';
export const USING_PAPER = 'Using Paper';

/** A change drawn before the engine confirms it. */
export type Optimistic =
  | { readonly op: 'reset'; readonly ref: BlockRef }
  | { readonly op: 'restore'; readonly ref: BlockRef; readonly version: BlockVersion }
  /** Undo of a confirmed write: puts back the copy that write kept. */
  | { readonly op: 'undo'; readonly ref: BlockRef; readonly versionId: string }
  /** Keep mine: your copy stays and the update notice goes. */
  | { readonly op: 'keep'; readonly ref: BlockRef };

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
    if (change.op === 'keep') return { ...entry, originalUpdated: false };
    return restoreEntry(entry, change.op === 'restore' ? change.version : undefined);
  });
  return { ...snapshot, blocks, broken };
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
  if (change.op === 'keep') return `Kept your ${label}`;
  return `${label} is back to the version from ${savedAtLabel(change.version.savedAt)}`;
}

/** The op phrase for "Couldn't <op>." when the engine gave no sentence. */
export function opPhrase(change: Optimistic, label: string): string {
  if (change.op === 'undo') return `undo the change to ${label}`;
  if (change.op === 'keep') return `keep your ${label}`;
  return `${change.op} ${label}`;
}

/** The history button's name for one file. */
export const historyLabel = (kind: BlockFileKind, label: string): string =>
  kind === 'home' ? 'History of the Home order' : `History of ${label}`;

/** The compare dialog's name for one file. */
export const compareLabel = (label: string): string => `Compare ${label}`;

/** One line of a comparison: in both files, only in yours, or only in our new original. */
export interface DiffLine {
  readonly side: 'both' | 'mine' | 'ours';
  readonly text: string;
}

/** What each side's mark says, so a line's side is never shown by color alone. */
export const DIFF_MARKS: Readonly<Record<DiffLine['side'], string>> = {
  both: ' ',
  mine: '−',
  ours: '+',
};

const lcsTable = (a: readonly string[], b: readonly string[]): number[][] => {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] =
        a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  return table;
};

/** A line diff of your copy against our original: shared lines once, then what only one side has, in file order. */
export function diffLines(mine: string, ours: string): readonly DiffLine[] {
  const a = mine.split('\n');
  const b = ours.split('\n');
  const table = lcsTable(a, b);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ side: 'both', text: a[i]! });
      i += 1;
      j += 1;
    } else if (j >= b.length || (i < a.length && table[i + 1]![j]! >= table[i]![j + 1]!)) {
      out.push({ side: 'mine', text: a[i]! });
      i += 1;
    } else {
      out.push({ side: 'ours', text: b[j]! });
      j += 1;
    }
  }
  return out;
}
