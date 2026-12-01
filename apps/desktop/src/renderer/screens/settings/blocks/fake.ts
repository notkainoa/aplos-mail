/**
 * An in-memory `BlocksSource` for the tests and the preview, standing in for the engine's block loader until it lands
 * on next. It keeps the loader's rules: Reset deletes your copy and keeps it in history, Restore copies a version back
 * and keeps the current file, and every write can be made to refuse with a plain reason.
 */
import { sameRef } from './model';
import type {
  BlockEntry,
  BlockRef,
  BlockVersion,
  BlocksSnapshot,
  BlocksSource,
  BlockWrite,
  BrokenBlock,
} from './source';

export interface FakeBlocksSeed {
  readonly snapshot: BlocksSnapshot;
  /** History by `kind:name`, newest first. */
  readonly history?: Readonly<Record<string, readonly BlockVersion[]>>;
  /** The clock for kept copies. */
  readonly now?: number;
}

export interface FakeBlocksSource extends BlocksSource {
  /** Every call, in order: "read", "reset rule:shop", "restore rule:shop v1". */
  readonly calls: string[];
  /** The next write answers this reason instead of landing. */
  refuseNext(reason: string): void;
  /** The next read throws. */
  failNextRead(): void;
  /** A file changed on disk. */
  emit(snapshot: BlocksSnapshot): void;
  current(): BlocksSnapshot;
}

const keyOf = (ref: BlockRef): string => `${ref.kind}:${ref.name}`;

export function createFakeBlocksSource(seed: FakeBlocksSeed): FakeBlocksSource {
  let snapshot = seed.snapshot;
  const history = new Map<string, BlockVersion[]>(
    Object.entries(seed.history ?? {}).map(([k, v]) => [k, [...v]]),
  );
  const listeners = new Set<(s: BlocksSnapshot) => void>();
  const calls: string[] = [];
  let refusal: string | undefined;
  let readFails = false;
  let counter = 0;

  const keep = (ref: BlockRef, summary: string | undefined): string => {
    counter += 1;
    const version: BlockVersion = {
      id: `kept-${counter}`,
      savedAt: (seed.now ?? 0) + counter,
      summary,
    };
    history.set(keyOf(ref), [version, ...(history.get(keyOf(ref)) ?? [])]);
    return version.id;
  };

  const versionsOf = (ref: BlockRef): number => history.get(keyOf(ref))?.length ?? 0;

  const refused = (): BlockWrite | undefined => {
    if (refusal === undefined) return undefined;
    const reason = refusal;
    refusal = undefined;
    return { ok: false, reason };
  };

  const entryOf = (ref: BlockRef): BlockEntry | undefined =>
    snapshot.blocks.find(b => sameRef(b, ref));
  const brokenOf = (ref: BlockRef): BrokenBlock | undefined =>
    snapshot.broken.find(b => sameRef(b, ref));

  const replace = (ref: BlockRef, entry: BlockEntry | undefined): void => {
    const others = snapshot.blocks.filter(b => !sameRef(b, ref));
    snapshot = {
      blocks: entry ? [...others, entry] : others,
      broken: snapshot.broken.filter(b => !sameRef(b, ref)),
    };
  };

  const reset = (ref: BlockRef): BlockWrite => {
    const entry = entryOf(ref);
    const broken = brokenOf(ref);
    if (entry?.origin === 'edited') {
      const kept = keep(ref, entry.summary);
      replace(ref, { ...entry, origin: 'ours', originalUpdated: false, versions: versionsOf(ref) });
      return { ok: true, kept };
    }
    if (broken?.fallback === 'ours') {
      const kept = keep(ref, undefined);
      replace(ref, entry ? { ...entry, versions: versionsOf(ref) } : undefined);
      return { ok: true, kept };
    }
    return {
      ok: false,
      reason: 'This file is not a copy of one of Aplos’s blocks, so there is nothing to reset to.',
    };
  };

  const restore = (ref: BlockRef, versionId: string): BlockWrite => {
    const version = history.get(keyOf(ref))?.find(v => v.id === versionId);
    if (!version)
      return { ok: false, reason: 'That version is no longer in history. Nothing changed.' };
    const entry = entryOf(ref);
    const broken = brokenOf(ref);
    if (ref.kind === 'home') return { ok: true, kept: keep(ref, undefined) };
    const kept = keep(ref, broken ? undefined : entry?.summary);
    const hasOurs =
      entry?.origin === 'ours' || entry?.origin === 'edited' || broken?.fallback === 'ours';
    replace(ref, {
      kind: ref.kind,
      name: ref.name,
      title: entry?.title,
      origin: hasOurs ? 'edited' : 'yours',
      summary: version.summary ?? entry?.summary ?? '',
      originalUpdated: false,
      versions: versionsOf(ref),
    });
    return { ok: true, kept };
  };

  return {
    calls,
    refuseNext(reason) {
      refusal = reason;
    },
    failNextRead() {
      readFails = true;
    },
    emit(next) {
      snapshot = next;
      listeners.forEach(listener => listener(next));
    },
    current: () => snapshot,
    async read() {
      calls.push('read');
      if (readFails) {
        readFails = false;
        throw new Error('read failed');
      }
      return snapshot;
    },
    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    async history(ref) {
      calls.push(`history ${keyOf(ref)}`);
      return history.get(keyOf(ref)) ?? [];
    },
    async reset(ref) {
      calls.push(`reset ${keyOf(ref)}`);
      return refused() ?? reset(ref);
    },
    async restore(ref, versionId) {
      calls.push(`restore ${keyOf(ref)} ${versionId}`);
      return refused() ?? restore(ref, versionId);
    },
  };
}
