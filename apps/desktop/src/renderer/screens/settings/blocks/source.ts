/**
 * What Settings → Blocks reads and writes, as one small typed interface (RETHINK.md Part 3 items 15 to 22 and 28). The
 * engine's block loader implements it; the preview and the tests use `createFakeBlocksSource` (`fake.ts`). The
 * renderer never imports the engine, so the kinds are written out here; they match `packages/engine/src/blocks`.
 * Every write answers `ok` or a plain reason, and the screen has already drawn the change by then (DESIGN.md §5 rules 1
 * and 11): a refusal puts it back with Retry.
 */

/** The settings kinds, each with its own folder (item 21). Panels are code and are listed elsewhere. */
export type BlockKind = 'section' | 'treatment' | 'rule' | 'theme' | 'keys';

/** Every file kind the loader checks: the settings kinds plus the `home` order file (item 23). */
export type BlockFileKind = BlockKind | 'home';

/** Ours ships read-only in the app; yours is a file in the data folder; edited is your copy of one of ours (item 28). */
export type BlockOrigin = 'ours' | 'yours' | 'edited';

/** One block by its file: the kind's folder and the file name without `.json`. */
export interface BlockRef {
  readonly kind: BlockFileKind;
  readonly name: string;
}

/** One block in use. */
export interface BlockEntry extends BlockRef {
  readonly kind: BlockKind;
  /** A section's heading, when its file sets one. */
  readonly title?: string;
  readonly origin: BlockOrigin;
  /** What it does in plain words, as the open-a-file check shows it (item 20): "Archives mail from shop.example". */
  readonly summary: string;
  /** Edited only: our original changed since you made your copy, so our update does not reach you (item 28). */
  readonly originalUpdated?: boolean;
  /** Earlier versions kept in `.history/` (item 22). */
  readonly versions: number;
}

/** A file the loader skipped (items 15, 18, 19). Home never breaks because of it. */
export interface BrokenBlock extends BlockRef {
  /** The plain reason, one sentence: "A key is used twice in Lists: E." */
  readonly reason: string;
  /** What runs instead: our default of the same name, or nothing. */
  readonly fallback: 'ours' | 'none';
  readonly versions: number;
}

/** One timestamped copy in `.history/`. */
export interface BlockVersion {
  readonly id: string;
  /** When the copy was kept, epoch ms: the moment the file changed away from it. */
  readonly savedAt: number;
  /** What that version did, in plain words; absent when it was itself broken. */
  readonly summary?: string;
}

/** The theme block the core and panels draw with: Settings' pick when it loads. */
export interface ActiveTheme {
  readonly name: string;
  readonly light: Readonly<Record<string, string>>;
  readonly night: Readonly<Record<string, string>>;
}

export interface BlocksSnapshot {
  readonly blocks: readonly BlockEntry[];
  readonly broken: readonly BrokenBlock[];
  /** Absent: Paper. */
  readonly theme?: ActiveTheme;
}

/** An edited default beside our updated original, each as the file's text (item 28 "compare"). */
export interface BlockComparison {
  readonly mine: string;
  readonly ours: string;
}

/** The engine's answer to a write. `kept` is the history copy of what the write replaced, so Undo can put it back. */
export type BlockWrite =
  { readonly ok: true; readonly kept?: string } | { readonly ok: false; readonly reason: string };

export interface BlocksSource {
  read(): Promise<BlocksSnapshot>;
  /** The snapshot the loader already holds, so Settings draws at once; undefined before its first load. */
  peek?(): BlocksSnapshot | undefined;
  /** A file changed on disk (you, your agent or an Aplos update): the new snapshot. Returns the unsubscribe. */
  subscribe(onChange: (snapshot: BlocksSnapshot) => void): () => void;
  /** Newest first. */
  history(ref: BlockRef): Promise<readonly BlockVersion[]>;
  /** Deletes your copy of one of ours, keeping it in history (item 28 "Reset to default"). */
  reset(ref: BlockRef): Promise<BlockWrite>;
  /** Copies a history version back over the file, keeping the current one in history (item 22). */
  restore(ref: BlockRef, versionId: string): Promise<BlockWrite>;
  /** Your copy and our updated original of an edited default whose original changed (item 28). */
  compare(ref: BlockRef): Promise<BlockComparison>;
  /** Keeps your copy and stops saying Aplos updated the original, until ours changes again. "Use the new one" is `reset`. */
  keepMine(ref: BlockRef): Promise<BlockWrite>;
}
