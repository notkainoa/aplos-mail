/** The loader's set as the resolver reads it (`LoadedBlocks`), for `compileBlocks`. */
import type { BlockSet, LoadedBlock } from '../loader';
import type { Loaded, LoadedBlocks } from '../resolve';
import type { BlockFile } from '../types';

type FileOf<K extends BlockFile['kind']> = Extract<BlockFile, { kind: K }>;

function loadedOf<K extends BlockFile['kind']>(
  set: BlockSet,
  kind: K,
): Loaded<FileOf<K>['block']>[] {
  const ofKind = set.blocks.filter(
    (b): b is LoadedBlock & { file: FileOf<K> } => b.file.kind === kind,
  );
  return ofKind.map(b => ({
    name: b.file.name,
    origin: b.source === 'user' ? 'yours' : 'ours',
    block: b.file.block as FileOf<K>['block'],
  }));
}

export function loadedBlocks(set: BlockSet): LoadedBlocks {
  const home = loadedOf(set, 'home')[0]?.block ?? { sections: [] };
  return {
    home,
    sections: loadedOf(set, 'section'),
    treatments: loadedOf(set, 'treatment'),
    rules: loadedOf(set, 'rule'),
  };
}
