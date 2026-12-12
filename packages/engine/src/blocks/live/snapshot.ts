/** What Settings → Blocks shows, built from the loader's set (the `BlocksSnapshot` of `@aplos/contract`). */
import type { BlocksSnapshot } from '@aplos/contract';
import type { CommandRegistry } from '../check/commands';
import { previewBlock } from '../check/preview';
import { BLOCK_EXTENSION, BLOCK_FOLDERS, HOME_FILE } from '../folders';
import type { BlockLoader, BlockRef, BlockSet, LoadedBlock, SkippedBlock } from '../loader';
import type { BlockFileKind } from '../types';

type Entry = BlocksSnapshot['blocks'][number];
type Broken = BlocksSnapshot['broken'][number];
type Theme = NonNullable<BlocksSnapshot['theme']>;

/** The block a path names even when its file name cannot be a block's, so Settings can list the file. */
export function refOfPath(path: string): BlockRef | undefined {
  if (!path.endsWith(BLOCK_EXTENSION)) return undefined;
  if (path === HOME_FILE) return { kind: 'home', name: 'home' };
  const cut = path.lastIndexOf('/') + 1;
  const folder = path.slice(0, cut);
  const kind = Object.entries(BLOCK_FOLDERS).find(([, f]) => f === folder)?.[0];
  const name = path.slice(cut, -BLOCK_EXTENSION.length);
  return kind && name ? { kind: kind as BlockFileKind, name } : undefined;
}

function originOf(block: LoadedBlock): Entry['origin'] {
  if (block.source === 'default') return 'ours';
  return block.editedDefault ? 'edited' : 'yours';
}

function entryOf(block: LoadedBlock, versions: number, commands?: CommandRegistry): Entry {
  const origin = originOf(block);
  const title = block.file.kind === 'section' ? block.file.block.title : undefined;
  return {
    kind: block.file.kind as Entry['kind'],
    name: block.file.name,
    ...(title ? { title } : {}),
    origin,
    summary: previewBlock(block.file, { commands }).summary,
    ...(origin === 'edited' && block.originalUpdated ? { originalUpdated: true } : {}),
    versions,
  };
}

/** Your broken file, or ours when no file of that name is in use (a broken default under your copy is not shown). */
function shownSkips(set: BlockSet): SkippedBlock[] {
  const used = new Set(set.blocks.map(block => block.path));
  const mine = new Set(set.skipped.filter(s => s.source === 'user').map(s => s.path));
  return set.skipped.filter(s => s.source === 'user' || (!used.has(s.path) && !mine.has(s.path)));
}

function fallbackOf(set: BlockSet, skipped: SkippedBlock): Broken['fallback'] {
  const ours = set.blocks.some(b => b.path === skipped.path && b.source === 'default');
  return ours ? 'ours' : 'none';
}

/**
 * The theme Settings picked (`appearance.theme`) when it loads; no pick is Paper, your edit of it included. A missing or
 * skipped pick, and our own Paper, leave the field out: the core draws Paper from its stylesheet.
 */
export function activeThemeOf(set: BlockSet, chosen: string | null | undefined): Theme | undefined {
  const name = chosen || 'paper';
  const block = set.blocks.find(b => b.file.kind === 'theme' && b.file.name === name);
  const file = block?.source === 'user' ? block.file : undefined;
  if (file?.kind !== 'theme') return undefined;
  return { name: file.name, light: { ...file.block.light }, night: { ...file.block.night } };
}

export async function snapshotOf(
  loader: BlockLoader,
  set: BlockSet,
  commands?: CommandRegistry,
  chosenTheme?: string | null,
): Promise<BlocksSnapshot> {
  const versions = async (ref: BlockRef) => (await loader.history(ref)).length;
  const blocks: Entry[] = [];
  for (const block of set.blocks)
    if (block.file.kind !== 'home')
      blocks.push(entryOf(block, await versions(block.file), commands));
  const broken: Broken[] = [];
  for (const skipped of shownSkips(set)) {
    const ref = skipped.ref ?? refOfPath(skipped.path);
    if (!ref) continue;
    // A name that cannot be a block's has no history.
    const kept = skipped.ref ? await versions(ref) : 0;
    broken.push({
      ...ref,
      reason: skipped.reason,
      fallback: fallbackOf(set, skipped),
      versions: kept,
    });
  }
  const theme = activeThemeOf(set, chosenTheme);
  return theme ? { blocks, broken, theme } : { blocks, broken };
}
