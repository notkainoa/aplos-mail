import { BLOCK_EXTENSION, BLOCK_FOLDERS, BLOCK_NAME, HOME_FILE } from '../folders';
import type { BlockFiles } from './files';
import { SETTINGS_KINDS } from './paths';

/** One root's block files: path -> text, plus the `.json` files whose names cannot be a block's. */
export interface Scan {
  texts: Map<string, string>;
  unreadable: Set<string>;
  badNames: Set<string>;
}

/** Dotfiles (an editor's swap file, our atomic-write temp file) and anything not `.json` are not block files. */
function isCandidate(file: string): boolean {
  return !file.startsWith('.') && file.endsWith(BLOCK_EXTENSION);
}

async function readInto(files: BlockFiles, path: string, scan: Scan) {
  try {
    const text = await files.read(path);
    if (text !== undefined) scan.texts.set(path, text);
  } catch {
    scan.unreadable.add(path);
  }
}

async function scanFolder(files: BlockFiles, folder: string, scan: Scan) {
  let names: string[];
  try {
    names = await files.list(folder);
  } catch {
    return;
  }
  for (const file of names.filter(isCandidate).sort()) {
    const path = `${folder}${file}`;
    if (BLOCK_NAME.test(file.slice(0, -BLOCK_EXTENSION.length))) await readInto(files, path, scan);
    else scan.badNames.add(path);
  }
}

/** Reads every settings folder and the `home` file. Never throws: a folder it cannot list counts as empty. */
export async function scanRoot(files: BlockFiles): Promise<Scan> {
  const scan: Scan = { texts: new Map(), unreadable: new Set(), badNames: new Set() };
  for (const kind of SETTINGS_KINDS) await scanFolder(files, BLOCK_FOLDERS[kind], scan);
  await readInto(files, HOME_FILE, scan);
  return scan;
}
