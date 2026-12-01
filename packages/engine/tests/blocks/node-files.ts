/** A Node `BlockFiles` over one folder, for the loader tests (the real host one lands with the host wiring). */
import { watch } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import {
  BlockFilesError,
  isBlockFolder,
  isBlockPath,
  type BlockFiles,
} from '../../src/blocks/loader/files';

function at(root: string, path: string): string {
  if (!isBlockPath(path)) throw new BlockFilesError('path');
  return join(root, ...path.split('/'));
}

let temps = 0;

export function nodeBlockFiles(root: string, options: { readOnly?: boolean } = {}): BlockFiles {
  const writable = () => {
    if (options.readOnly) throw new BlockFilesError('readOnly');
  };
  return {
    async list(folder) {
      if (!isBlockFolder(folder)) throw new BlockFilesError('path');
      const dir = folder === '' ? root : at(root, folder.slice(0, -1));
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      return entries.filter(entry => entry.isFile()).map(entry => entry.name);
    },
    async read(path) {
      const file = at(root, path);
      const info = await lstat(file).catch(() => undefined);
      if (!info?.isFile()) return undefined;
      return readFile(file, 'utf8').catch(() => undefined);
    },
    async write(path, text) {
      writable();
      const file = at(root, path);
      await mkdir(dirname(file), { recursive: true });
      const temp = join(dirname(file), `.tmp-${process.pid}-${++temps}`);
      await writeFile(temp, text, 'utf8');
      await rename(temp, file);
    },
    async remove(path) {
      writable();
      await rm(at(root, path), { force: true });
    },
    watch(changed) {
      const watcher = watch(root, { recursive: true }, (_event, name) => {
        if (name) changed(String(name).split(sep).join('/'));
      });
      return () => watcher.close();
    },
  };
}
