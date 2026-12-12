/**
 * The running block loader as Settings → Blocks and the record use it (RETHINK.md Part 3 items 15 to 22 and 28): a
 * snapshot to read and one after every change on disk, each version's summary, Reset to default and restore, and the
 * compiled blocks after every change.
 */
import type {
  BlockChange,
  BlockComparison,
  BlockPreviewResult,
  BlockPreviewSpeed,
  BlocksSnapshot,
  BlockVersion,
  BlockWrite,
} from '@aplos/contract';
import { blockPath } from '../loader/paths';
import type { Clock } from '../../ports/time';
import type { CommandRegistry } from '../check/commands';
import { previewBlock } from '../check/preview';
import {
  BlockFilesError,
  checkBlockContent,
  openBlockLoader,
  type BlockFiles,
  type BlockLoader,
  type BlockRef,
  type BlockSet,
  type ChangeLine,
  type HistoryEntry,
} from '../loader';
import { readVersion } from '../loader/history';
import {
  compileBlocks,
  hasTopicMatch,
  matchableBlocks,
  type CompiledBlocks,
  type LoadedBlocks,
} from '../resolve';
import type { BlockBodies, BlockFileKind, RuleBlock, SectionBlock, TreatmentBlock } from '../types';
import { loadedBlocks } from './compiled';
import { snapshotOf } from './snapshot';

export interface BlocksServiceOptions {
  user: BlockFiles;
  defaults: BlockFiles;
  clock: Pick<Clock, 'now'>;
  commands?: CommandRegistry;
  /** The theme Settings picked (`appearance.theme`), read for every snapshot; absent or null is Paper. */
  chosenTheme?(): string | null | undefined;
  /** After every change, whoever made it; `outside` holds the lines of changes made outside Aplos (item 27). */
  onSnapshot?(snapshot: BlocksSnapshot, outside: readonly BlockChange[]): void;
  /** After every change: what Home and the record run on now, and the blocks it was compiled from (the decider reads their kinds). */
  onCompiled?(compiled: CompiledBlocks, loaded: LoadedBlocks): void;
}

export interface BlocksService {
  /** The running loader, for other engine callers (the sidebar agent's block tool). */
  readonly loader: BlockLoader;
  read(): Promise<BlocksSnapshot>;
  /** Newest first. */
  history(ref: BlockRef): Promise<BlockVersion[]>;
  reset(ref: BlockRef): Promise<BlockWrite>;
  restore(ref: BlockRef, versionId: string): Promise<BlockWrite>;
  /** One whole file as yours, checked first; `kept` undoes it. */
  save(ref: BlockRef, text: string): Promise<BlockWrite>;
  /** Undefined when you have no copy of one of ours by that name. */
  compare(ref: BlockRef): Promise<BlockComparison | undefined>;
  keepMine(ref: BlockRef): Promise<BlockWrite>;
  /** Settings picked another theme: a new snapshot goes to `onSnapshot`, with nothing recompiled. */
  themeChanged(): void;
  /** Validates a block file through the loader's schema check and returns its plain-words preview without writing. */
  preview(ref: BlockRef, text: string): BlockPreviewResult;
  close(): Promise<void>;
}

const GONE = 'That earlier version is gone.';

const REFUSALS: Readonly<Record<string, string>> = {
  path: 'That is not the name of a block file.',
  readOnly: 'Aplos cannot change that file.',
  io: 'Aplos could not write the file. Try again.',
  'there is no default with that name': 'There is no default with that name.',
  'not an earlier version': GONE,
  'that earlier version is gone': GONE,
};

function plainReason(error: unknown): string {
  const key = error instanceof BlockFilesError ? error.reason : (error as Error)?.message;
  return REFUSALS[key ?? ''] ?? 'Aplos could not change the file. Try again.';
}

async function written(change: () => Promise<ChangeLine | undefined>): Promise<BlockWrite> {
  try {
    const line = await change();
    return line?.undo ? { ok: true, kept: line.undo } : { ok: true };
  } catch (error) {
    return { ok: false, reason: plainReason(error) };
  }
}

function summaryOf(ref: BlockRef, text: string | undefined, commands?: CommandRegistry) {
  if (text === undefined) return undefined;
  const check = checkBlockContent(ref.kind, text, commands);
  if (!check.ok) return undefined;
  const file = { kind: ref.kind, name: ref.name, block: check.block };
  return previewBlock(file as Parameters<typeof previewBlock>[0], { commands }).summary;
}

const changeOf = ({ line, ref, undo, problem }: ChangeLine): BlockChange => ({
  line: clampReason(line),
  ...(ref ? { ref } : {}),
  ...(undo ? { undo } : {}),
  ...(problem ? { problem: true } : {}),
});

function speedOf(ref: BlockRef, block: BlockBodies[BlockFileKind]): BlockPreviewSpeed {
  const empty: LoadedBlocks = { home: { sections: [] }, sections: [], treatments: [], rules: [] };
  const loaded: LoadedBlocks =
    ref.kind === 'section'
      ? { ...empty, sections: [{ name: ref.name, origin: 'yours', block: block as SectionBlock }] }
      : ref.kind === 'treatment'
        ? {
            ...empty,
            treatments: [{ name: ref.name, origin: 'yours', block: block as TreatmentBlock }],
          }
        : ref.kind === 'rule'
          ? { ...empty, rules: [{ name: ref.name, origin: 'yours', block: block as RuleBlock }] }
          : empty;
  const compiled = compileBlocks(loaded);
  if (matchableBlocks(compiled).length === 0) return 'none';
  return hasTopicMatch(compiled) ? 'batched' : 'immediate';
}

const MAX_REASON_CHARS = 2_000;

function clampReason(value: string): string {
  return value.length <= MAX_REASON_CHARS ? value : `${value.slice(0, MAX_REASON_CHARS - 1)}…`;
}

function previewOf(ref: BlockRef, text: string, commands?: CommandRegistry): BlockPreviewResult {
  try {
    blockPath(ref);
  } catch (error) {
    return { ok: false, reason: clampReason(plainReason(error)) };
  }
  const check = checkBlockContent(ref.kind, text, commands);
  if (!check.ok) return { ok: false, reason: clampReason(check.reason) };
  const file = { kind: ref.kind, name: ref.name, block: check.block };
  const out = previewBlock(file as Parameters<typeof previewBlock>[0], { commands });
  return {
    ok: true,
    summary: clampReason(out.summary),
    details: out.details.map(clampReason),
    speed: speedOf(ref, check.block as BlockBodies[BlockFileKind]),
  };
}

export async function openBlocksService(options: BlocksServiceOptions): Promise<BlocksService> {
  const { user, commands } = options;
  const snapshot = (set: BlockSet) => snapshotOf(loader, set, commands, options.chosenTheme?.());
  let queue = Promise.resolve();
  const later = (run: () => Promise<void>) => {
    queue = queue.then(run).catch(() => undefined);
  };
  const changed = (set: BlockSet, outside: readonly BlockChange[]) =>
    later(async () => {
      const loaded = loadedBlocks(set);
      options.onCompiled?.(compileBlocks(loaded), loaded);
      options.onSnapshot?.(await snapshot(set), outside);
    });
  const loader = await openBlockLoader({
    user,
    defaults: options.defaults,
    clock: options.clock,
    commands,
    onChange: (lines, set, outside) => changed(set, outside ? lines.map(changeOf) : []),
  });
  const versionOf = async (ref: BlockRef, entry: HistoryEntry): Promise<BlockVersion> => {
    const text = await readVersion(user, entry).catch(() => undefined);
    const summary = summaryOf(ref, text, commands);
    return { id: entry.id, savedAt: entry.at, ...(summary ? { summary } : {}) };
  };
  return {
    loader,
    read: () => snapshot(loader.current()),
    async history(ref) {
      const entries = await loader.history(ref).catch(() => []);
      return Promise.all(entries.map(entry => versionOf(ref, entry)));
    },
    reset: ref => written(() => loader.reset(ref)),
    async restore(ref, versionId) {
      const entries = await loader.history(ref).catch(() => []);
      if (!entries.some(entry => entry.id === versionId)) return { ok: false, reason: GONE };
      return written(() => loader.undo(versionId));
    },
    async save(ref, text) {
      const check = checkBlockContent(ref.kind, text, commands);
      if (!check.ok) return { ok: false, reason: `Not saved: ${check.reason}` };
      return written(() => loader.save(ref, text));
    },
    async compare(ref) {
      const path = (() => {
        try {
          return blockPath(ref);
        } catch {
          return undefined;
        }
      })();
      if (!path) return undefined;
      const [mine, ours] = await Promise.all([user.read(path), loader.original(ref)]);
      return mine === undefined || ours === undefined ? undefined : { mine, ours };
    },
    keepMine: ref =>
      written(async () => {
        await loader.keepMine(ref);
        return undefined;
      }),
    themeChanged: () =>
      later(async () => {
        options.onSnapshot?.(await snapshot(loader.current()), []);
      }),
    preview: (ref, text) => previewOf(ref, text, commands),
    async close() {
      await loader.close();
      await queue;
    },
  };
}
