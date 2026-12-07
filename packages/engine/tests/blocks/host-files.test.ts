import assert from 'node:assert/strict';
import { existsSync, readdirSync, watch } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  blocksFolder,
  hostBlockFolders,
  nodeBlockFiles,
} from '../../../../apps/desktop/src/host/blocks/files';

async function temp(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'aplos-host-blocks-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('your block folder is under the data folder', () => {
  assert.equal(blocksFolder(join('/data', 'Aplos')), join('/data', 'Aplos', 'blocks'));
  assert.equal(hostBlockFolders('/data').defaults, undefined);
});

test('write is atomic: the kind folder only ever holds the finished file', async t => {
  const root = await temp(t);
  const files = nodeBlockFiles(root);
  await files.write('sections/Soccer.json', '{ "match": {} }\n');
  assert.deepEqual(readdirSync(join(root, 'sections')), ['Soccer.json']);
  assert.equal(await files.read('sections/Soccer.json'), '{ "match": {} }\n');
  assert.deepEqual(await files.list('sections/'), ['Soccer.json']);
  await files.remove('sections/Soccer.json');
  await files.remove('sections/Soccer.json');
  assert.equal(await files.read('sections/Soccer.json'), undefined);
});

test('read-only refuses writes; bad paths and symlinked folders are refused', async t => {
  const root = await temp(t);
  const outside = await temp(t);
  await writeFile(join(outside, 'x.json'), '{}');
  await symlink(outside, join(root, 'sections'));
  const files = nodeBlockFiles(root);
  assert.equal(await files.read('sections/x.json'), undefined);
  assert.deepEqual(await files.list('sections/'), []);
  await assert.rejects(files.write('sections/y.json', '{}'), /path/);
  assert.equal(existsSync(join(outside, 'y.json')), false);
  await assert.rejects(files.read('../x.json'), /path/);
  await assert.rejects(nodeBlockFiles(root, { readOnly: true }).write('a.json', '{}'), /readOnly/);
});

test('watch reports a file someone else changed', async t => {
  const root = await temp(t);
  const files = nodeBlockFiles(root);
  const seen: string[] = [];
  const stop = files.watch(path => seen.push(path));
  t.after(stop);
  await mkdir(join(root, 'themes'), { recursive: true });
  await writeFile(join(root, 'themes', 'night.json'), '{}');
  const end = Date.now() + 5_000;
  while (!seen.includes('themes/night.json') && Date.now() < end)
    await new Promise(r => setTimeout(r, 25));
  assert.ok(seen.includes('themes/night.json'));
  assert.equal(await readFile(join(root, 'themes', 'night.json'), 'utf8'), '{}');
});

test('a change the watcher never reported is caught up, in a folder made after the watch started', async t => {
  const root = await temp(t);
  const quiet: typeof watch = ((folder: string) => watch(folder, () => undefined)) as typeof watch;
  const files = nodeBlockFiles(root, { watchFolder: quiet });
  await files.write('rules/old.json', '{}');
  const seen: string[] = [];
  const stop = files.watch(path => seen.push(path));
  t.after(stop);
  await mkdir(join(root, 'themes'), { recursive: true });
  await writeFile(join(root, 'themes', 'night.json'), '{}');
  await files.write('rules/old.json', '{ "match": {} }');
  const end = Date.now() + 5_000;
  while (seen.length < 2 && Date.now() < end) await new Promise(r => setTimeout(r, 25));
  assert.deepEqual(seen.sort(), ['rules/old.json', 'themes/night.json']);
});

test('catch-up skips a folder it cannot read and keeps watching the rest', async t => {
  const root = await temp(t);
  const quiet: typeof watch = ((folder: string) => watch(folder, () => undefined)) as typeof watch;
  const files = nodeBlockFiles(root, { watchFolder: quiet });
  await mkdir(join(root, 'locked'));
  await writeFile(join(root, 'locked', 'x.json'), '{}');
  await chmod(join(root, 'locked'), 0o000);
  const seen: string[] = [];
  const stop = files.watch(path => seen.push(path));
  try {
    await files.write('rules/new.json', '{}');
    const end = Date.now() + 5_000;
    while (seen.length < 1 && Date.now() < end) await new Promise(r => setTimeout(r, 25));
  } finally {
    stop();
    await chmod(join(root, 'locked'), 0o700);
  }
  assert.deepEqual(seen, ['rules/new.json']);
});
