import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { CORE_COMMANDS } from '../../src/blocks/check/commands';
import { openBlockLoader, type BlockLoaderOptions, type ChangeLine } from '../../src/blocks/loader';
import { nodeBlockFiles } from './node-files';

const NEEDS_YOU = '{ "title": "Needs you", "match": { "job": "ask" } }\n';
const SOCCER =
  '{ "match": { "topic": "the kids\' soccer team", "sender": "coach@club.example" } }\n';
const SOCCER_2 = '{ "match": { "topic": "soccer" } }\n';
const NEEDS = { kind: 'section', name: 'needs-you' } as const;
const SOCCER_REF = { kind: 'section', name: 'Soccer' } as const;

interface Rig {
  user: string;
  ours: string;
  clock: { now(): number; at: number };
  lines: ChangeLine[];
  /** `unwatched`: refreshes happen only when the test calls `refresh`. */
  open(
    how?: 'unwatched',
    extra?: Pick<BlockLoaderOptions, 'commands' | 'onChange'>,
  ): ReturnType<typeof openBlockLoader>;
}

async function put(root: string, path: string, text: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

async function rig(t: TestContext, defaults: Record<string, string> = {}): Promise<Rig> {
  const base = await mkdtemp(join(tmpdir(), 'aplos-blocks-'));
  const opened: { close(): Promise<void> }[] = [];
  t.after(async () => {
    for (const loader of opened) await loader.close();
    await rm(base, { recursive: true, force: true });
  });
  const user = join(base, 'data');
  const ours = join(base, 'defaults');
  await mkdir(user);
  await mkdir(ours);
  for (const [path, text] of Object.entries(defaults)) await put(ours, path, text);
  const clock = {
    at: Date.UTC(2026, 10, 30, 20, 5),
    now() {
      return (this.at += 1000);
    },
  };
  const lines: ChangeLine[] = [];
  const open: Rig['open'] = async (how, extra) => {
    const files = nodeBlockFiles(user);
    const loader = await openBlockLoader({
      user: how === 'unwatched' ? { ...files, watch: () => () => undefined } : files,
      defaults: nodeBlockFiles(ours, { readOnly: true }),
      clock,
      onChange: changed => lines.push(...changed),
      ...extra,
    });
    opened.push(loader);
    return loader;
  };
  return { user, ours, clock, lines, open };
}

const names = (loader: Awaited<ReturnType<typeof openBlockLoader>>) =>
  loader.current().blocks.map(b => `${b.source}:${b.file.kind}/${b.file.name}`);

test('reads one folder per kind and the home file, and leaves panels alone', async t => {
  const r = await rig(t);
  await put(r.user, 'sections/Soccer.json', SOCCER);
  await put(
    r.user,
    'treatments/shipping.json',
    '{ "match": { "kind": "shipping" }, "shape": "line" }',
  );
  await put(
    r.user,
    'rules/shop.json',
    '{ "match": { "sender": "shop.example" }, "actions": [{ "do": "archive" }] }',
  );
  await put(r.user, 'themes/dusk.json', '{ "light": { "--ink": "#111111" }, "night": {} }');
  await put(r.user, 'keys/mine.json', '{ "bindings": { "list": { "e": "mail.done" } } }');
  await put(r.user, 'home.json', '{ "sections": ["Soccer"] }');
  await put(r.user, 'panels/home.json', '{ "anything": true }');
  const loader = await r.open();
  assert.deepEqual(names(loader).sort(), [
    'user:home/home',
    'user:keys/mine',
    'user:rule/shop',
    'user:section/Soccer',
    'user:theme/dusk',
    'user:treatment/shipping',
  ]);
  assert.deepEqual(loader.current().skipped, []);
});

test('skips a broken file with a plain reason and keeps the rest', async t => {
  const r = await rig(t);
  await put(r.user, 'sections/Soccer.json', SOCCER);
  await put(r.user, 'sections/broken.json', '{ "match": { "job": "asks" } ');
  await put(r.user, 'rules/sends.json', '{ "match": {}, "actions": [{ "do": "send" }] }');
  const loader = await r.open();
  assert.deepEqual(names(loader), ['user:section/Soccer']);
  const reasons = Object.fromEntries(loader.current().skipped.map(s => [s.path, s.reason]));
  assert.match(reasons['sections/broken.json'], /^This is not valid JSON/);
  assert.equal(
    reasons['rules/sends.json'],
    'In actions › item 1 › do: should be one of archive, label, markRead, snooze, pin, notify.',
  );
});

test('a broken file of yours falls back to our default, so Home never breaks', async t => {
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  await put(r.user, 'sections/needs-you.json', '{ "title": "Mine" }');
  const loader = await r.open();
  assert.deepEqual(names(loader), ['default:section/needs-you']);
  assert.deepEqual(
    loader.current().skipped.map(s => [s.path, s.source, s.reason]),
    [['sections/needs-you.json', 'user', '"match" is missing.']],
  );
});

test('names a file whose name cannot be a block, and ignores dotfiles and other files', async t => {
  const r = await rig(t);
  await put(r.user, 'sections/My Soccer.json', SOCCER);
  await put(r.user, 'sections/.Soccer.json.swp', 'x');
  await put(r.user, 'sections/notes.txt', 'x');
  const loader = await r.open();
  assert.deepEqual(names(loader), []);
  const [skipped] = loader.current().skipped;
  assert.equal(skipped.path, 'sections/My Soccer.json');
  assert.match(skipped.reason, /^A block file name uses only letters, digits/);
});

test('a file of yours replaces our read-only default with the same name', async t => {
  const r = await rig(t, {
    'sections/needs-you.json': NEEDS_YOU,
    'home.json': '{ "sections": ["needs-you"] }',
  });
  await put(r.user, 'sections/needs-you.json', '{ "title": "Asks", "match": { "job": "ask" } }');
  const loader = await r.open();
  assert.deepEqual(names(loader), ['default:home/home', 'user:section/needs-you']);
  const mine = loader.current().blocks.find(b => b.file.kind === 'section');
  assert.equal(mine?.editedDefault, true);
  assert.equal(mine?.originalUpdated, false);
  assert.equal(await readFile(join(r.ours, 'sections/needs-you.json'), 'utf8'), NEEDS_YOU);
});

test('Edit copies our default into your folder; Aplos updating the original is noticed by content', async t => {
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  const first = await r.open();
  const edit = await first.edit(NEEDS);
  assert.equal(edit?.line, 'Section needs-you is now your copy to edit.');
  assert.equal(await readFile(join(r.user, 'sections/needs-you.json'), 'utf8'), NEEDS_YOU);
  assert.equal(await first.edit(NEEDS), undefined);
  await first.save(NEEDS, '{ "title": "Asks", "match": { "job": "ask" } }');
  await first.close();

  await put(r.ours, 'sections/needs-you.json', NEEDS_YOU);
  const sameText = await r.open();
  assert.equal(
    sameText.current().blocks[0].originalUpdated,
    false,
    'a rewrite with the same text is no update',
  );
  await sameText.close();

  await put(
    r.ours,
    'sections/needs-you.json',
    '{ "title": "Needs you", "match": { "job": ["ask"] } }\n',
  );
  const updated = await r.open();
  const [mine] = updated.current().blocks;
  assert.equal(mine.source, 'user');
  assert.equal(mine.editedDefault, true);
  assert.equal(mine.originalUpdated, true);
  assert.match((await updated.original(NEEDS)) ?? '', /\["ask"\]/);
});

test('a copy written by someone else is tracked from the default it first saw', async t => {
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  await put(r.user, 'sections/needs-you.json', '{ "match": { "job": "ask" } }');
  await (await r.open()).close();
  await put(
    r.ours,
    'sections/needs-you.json',
    '{ "title": "Asks for you", "match": { "job": "ask" } }',
  );
  const loader = await r.open();
  assert.equal(loader.current().blocks[0].originalUpdated, true);
});

test('Reset to default deletes your copy, and Undo brings it back', async t => {
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  const mine = '{ "title": "Asks", "match": { "job": "ask" } }';
  await put(r.user, 'sections/needs-you.json', mine);
  const loader = await r.open();
  const reset = await loader.reset(NEEDS);
  assert.equal(reset?.line, 'Section needs-you is back to the default.');
  assert.equal(existsSync(join(r.user, 'sections/needs-you.json')), false);
  assert.deepEqual(names(loader), ['default:section/needs-you']);
  await loader.undo(reset?.undo ?? '');
  assert.equal(await readFile(join(r.user, 'sections/needs-you.json'), 'utf8'), mine);
  assert.equal(loader.current().blocks[0].source, 'user');
  await assert.rejects(loader.reset(SOCCER_REF), /no default/);
});

test('a guarded Undo puts the kept version back only while the file still reads what it expects', async t => {
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  const mine = '{ "title": "Asks", "match": { "job": "ask" } }';
  const agents = '{ "title": "Asked", "match": { "job": "ask" } }';
  await put(r.user, 'sections/needs-you.json', mine);
  const loader = await r.open();
  const edit = await loader.save(NEEDS, agents);
  const reset = loader.reset(NEEDS);
  const undone = loader.undo(edit?.undo ?? '', { expect: agents });
  assert.equal((await reset)?.line, 'Section needs-you is back to the default.');
  assert.deepEqual(await undone, { changedMeanwhile: true }, 'the reset came first, so it stays');
  assert.equal(existsSync(join(r.user, 'sections/needs-you.json')), false);
  assert.deepEqual(names(loader), ['default:section/needs-you']);
  const back = await loader.undo(edit?.undo ?? '', { expect: undefined });
  assert.ok(back && 'line' in back, 'with what is there now it undoes');
  assert.equal(await readFile(join(r.user, 'sections/needs-you.json'), 'utf8'), mine);
});

test('every change keeps a timestamped copy of the old file in .history/, and Undo copies it back', async t => {
  const r = await rig(t);
  const loader = await r.open();
  const created = await loader.save(SOCCER_REF, SOCCER);
  assert.equal(created?.line, 'New section Soccer.');
  const changed = await loader.save(SOCCER_REF, SOCCER_2);
  assert.equal(changed?.line, 'Changed section Soccer.');
  assert.equal(await loader.save(SOCCER_REF, SOCCER_2), undefined, 'the same text is no change');
  assert.deepEqual((await readdir(join(r.user, '.history/sections'))).sort(), [
    'Soccer.20261130T200501000Z.absent',
    'Soccer.20261130T200502000Z.json',
  ]);
  assert.equal(
    await readFile(join(r.user, '.history/sections/Soccer.20261130T200502000Z.json'), 'utf8'),
    SOCCER,
  );

  const undone = await loader.undo(changed?.undo ?? '');
  assert.equal(await readFile(join(r.user, 'sections/Soccer.json'), 'utf8'), SOCCER);
  assert.equal(undone?.line, 'Changed section Soccer.');
  await loader.undo(created?.undo ?? '');
  assert.equal(existsSync(join(r.user, 'sections/Soccer.json')), false);
  const history = await loader.history(SOCCER_REF);
  assert.equal(history.length, 4);
  assert.ok(
    history.every((entry, i) => i === 0 || entry.at <= history[i - 1].at),
    'newest first',
  );
  await assert.rejects(loader.undo('sections/Soccer.json'), /not an earlier version/);
});

test('notices a file someone else added, changed or removed, as one plain line with Undo', async t => {
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  const loader = await r.open('unwatched');
  await put(r.user, 'sections/Soccer.json', SOCCER);
  const [added] = await loader.refresh();
  assert.equal(added.line, 'New section Soccer.');
  assert.deepEqual(
    r.lines.map(l => l.line),
    ['New section Soccer.'],
  );

  await put(r.user, 'sections/Soccer.json', '{ "match": { "job": "soccer" } }');
  const [broken] = await loader.refresh();
  assert.equal(
    broken.line,
    'Section Soccer has a problem, so it is skipped: In match › job: should be one of ask, update, read, newPerson, record, other, or a list of them.',
  );
  await loader.undo(broken.undo ?? '');
  assert.equal(await readFile(join(r.user, 'sections/Soccer.json'), 'utf8'), SOCCER);

  await unlink(join(r.user, 'sections/Soccer.json'));
  const [removed] = await loader.refresh();
  assert.equal(removed.line, 'Removed section Soccer.');
  await loader.undo(removed.undo ?? '');
  assert.equal(
    await readFile(join(r.user, 'sections/Soccer.json'), 'utf8'),
    SOCCER,
    'the copy Aplos had read',
  );

  await put(r.user, 'home.json', '{ "sections": ["Soccer", "needs-you"] }');
  await put(r.user, 'sections/needs-you.json', '{ "match": { "job": "ask" } }');
  await put(r.user, 'sections/Kid Soccer.json', SOCCER);
  assert.deepEqual(
    (await loader.refresh()).map(l => l.line),
    [
      'New Home order.',
      'Changed section needs-you.',
      'Skipped sections/Kid Soccer.json: a block file name uses only letters, digits, - and _ (up to 64, starting with a letter or digit), then .json.',
    ],
  );
  assert.deepEqual(await loader.refresh(), [], 'nothing new');
  await rm(join(r.user, 'sections/Kid Soccer.json'));
  assert.deepEqual(
    (await loader.refresh()).map(l => l.line),
    ['Removed sections/Kid Soccer.json.'],
    'a deleted badly named file leaves the skipped list',
  );
  assert.ok(!JSON.stringify(loader.current().skipped).includes('Kid Soccer'));

  const undoAdd = await loader.undo(added.undo ?? '');
  assert.equal(undoAdd?.line, 'Removed section Soccer.');
});

test('watches the folder: an edit by an agent arrives as a line, and Aplos’s own writes are not repeated', async t => {
  const r = await rig(t);
  const loader = await r.open();
  await loader.save(SOCCER_REF, SOCCER);
  await put(
    r.user,
    'rules/shop.json',
    '{ "match": { "sender": "shop.example" }, "actions": [{ "do": "pin" }] }',
  );
  const deadline = Date.now() + 5000;
  while (!r.lines.some(l => l.line === 'New rule shop.') && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 20));
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(
    r.lines.map(l => l.line),
    ['New section Soccer.', 'New rule shop.'],
  );
  assert.deepEqual(names(loader), ['user:rule/shop', 'user:section/Soccer']);
});

test('never writes to our defaults', async t => {
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  const loader = await r.open();
  await loader.edit(NEEDS);
  await loader.save(NEEDS, '{ "match": {} }');
  await loader.reset(NEEDS);
  assert.deepEqual(await readdir(r.ours, { recursive: true }), [
    'sections',
    'sections/needs-you.json',
  ]);
  assert.equal(await readFile(join(r.ours, 'sections/needs-you.json'), 'utf8'), NEEDS_YOU);
});

test('versions kept in the same millisecond list newest first', async t => {
  const r = await rig(t);
  r.clock.now = () => r.clock.at;
  const loader = await r.open('unwatched');
  await loader.save(SOCCER_REF, SOCCER);
  await loader.save(SOCCER_REF, SOCCER_2);
  await loader.save(SOCCER_REF, NEEDS_YOU);
  const history = await loader.history(SOCCER_REF);
  assert.deepEqual(
    history.map(entry => entry.id.slice(entry.id.lastIndexOf('/') + 1)),
    [
      'Soccer.20261130T200500000Z-3.json',
      'Soccer.20261130T200500000Z-2.json',
      'Soccer.20261130T200500000Z.absent',
    ],
  );
  await loader.undo(history[0].id);
  assert.equal(await readFile(join(r.user, 'sections/Soccer.json'), 'utf8'), SOCCER_2);
});

test('a save over an edit not yet noticed keeps that edit, so Undo brings it back', async t => {
  const r = await rig(t);
  const loader = await r.open('unwatched');
  await loader.save(SOCCER_REF, SOCCER);
  await put(r.user, 'sections/Soccer.json', SOCCER_2);
  const saved = await loader.save(SOCCER_REF, NEEDS_YOU);
  await loader.undo(saved?.undo ?? '');
  assert.equal(await readFile(join(r.user, 'sections/Soccer.json'), 'utf8'), SOCCER_2);
});

test('a copy of yours that cannot be read is skipped, and Reset to default still deletes it', async t => {
  if (process.getuid?.() === 0) {
    t.skip('root can read any file');
    return;
  }
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  const mine = join(r.user, 'sections/needs-you.json');
  await put(r.user, 'sections/needs-you.json', NEEDS_YOU);
  await chmod(mine, 0o000);
  const loader = await r.open('unwatched');
  assert.deepEqual(names(loader), ['default:section/needs-you']);
  assert.deepEqual(
    loader.current().skipped.map(s => [s.source, s.reason]),
    [['user', 'Aplos could not read this file.']],
  );
  const reset = await loader.reset(NEEDS);
  assert.equal(reset?.undo, undefined, 'a file Aplos could not read cannot be brought back');
  assert.equal(existsSync(mine), false);
  assert.deepEqual(loader.current().skipped, []);
});

test('a copy of yours that stops being readable gives way to our default', async t => {
  if (process.getuid?.() === 0) {
    t.skip('root can read any file');
    return;
  }
  const r = await rig(t, { 'sections/needs-you.json': NEEDS_YOU });
  const mine = join(r.user, 'sections/needs-you.json');
  await put(r.user, 'sections/needs-you.json', '{ "title": "Asks", "match": { "job": "ask" } }');
  const loader = await r.open('unwatched');
  assert.deepEqual(names(loader), ['user:section/needs-you']);
  await chmod(mine, 0o000);
  const [line] = await loader.refresh();
  assert.equal(line.line, 'Aplos cannot read section needs-you, so it is skipped.');
  assert.equal(line.undo, undefined);
  assert.deepEqual(names(loader), ['default:section/needs-you']);
  assert.deepEqual(
    loader.current().skipped.map(s => s.source),
    ['user'],
  );
  await chmod(mine, 0o644);
  assert.deepEqual(
    (await loader.refresh()).map(l => l.line),
    ['Section needs-you can be read again.'],
  );
  assert.deepEqual(names(loader), ['user:section/needs-you']);
});

test('a theme below the contrast minimums or a keys file that breaks the key rules is skipped with its reason', async t => {
  const r = await rig(t);
  await put(
    r.user,
    'themes/pale.json',
    '{ "light": { "--ink": "#cccccc", "--canvas": "#ffffff" }, "night": {} }',
  );
  await put(
    r.user,
    'keys/odd.json',
    '{ "bindings": { "list": { "e": "mail.done", "q": "mail.teleport" } } }',
  );
  await put(r.user, 'keys/steal.json', '{ "bindings": { "global": { "meta+k": "mail.done" } } }');
  await put(r.user, 'keys/mine.json', '{ "bindings": { "list": { "e": "mail.done" } } }');
  const loader = await r.open('unwatched');
  assert.deepEqual(names(loader), ['user:keys/mine']);
  const reasons = new Map(loader.current().skipped.map(s => [s.path, s.reason]));
  assert.match(
    reasons.get('themes/pale.json') ?? '',
    /^Light: --ink on --canvas has 1\.61:1 contrast .*\(and 10 more problems\)\.$/,
  );
  assert.match(reasons.get('keys/odd.json') ?? '', /unknown command "mail\.teleport"/);
  assert.match(reasons.get('keys/steal.json') ?? '', /⌘K can never be unbound or rebound/);
  const line = await loader.save(
    { kind: 'theme', name: 'pale2' },
    '{ "light": { "--ink": "#cccccc" }, "night": {} }',
  );
  assert.match(line?.line ?? '', /^Theme pale2 has a problem, so it is skipped: /);
});

test('a file that was never readable and is then deleted is reported as removed, not as readable again', async t => {
  if (process.getuid?.() === 0) {
    t.skip('root can read any file');
    return;
  }
  const r = await rig(t);
  const mine = join(r.user, 'sections/Soccer.json');
  await put(r.user, 'sections/Soccer.json', SOCCER);
  await chmod(mine, 0o000);
  const loader = await r.open('unwatched');
  await unlink(mine);
  assert.deepEqual(
    (await loader.refresh()).map(l => l.line),
    ['Removed section Soccer.'],
  );
  assert.deepEqual(loader.current().skipped, []);
});

test('a keys file may name a command a panel declares once the loader is given it', async t => {
  const r = await rig(t);
  await put(r.user, 'keys/tasks.json', '{ "bindings": { "list": { "t": "tasks.add" } } }');
  const core = await r.open('unwatched');
  assert.match(core.current().skipped[0]?.reason ?? '', /unknown command "tasks\.add"/);
  const panel = { id: 'tasks.add', label: 'Add a task', contexts: ['list'] } as const;
  const withPanel = await r.open('unwatched', { commands: [...CORE_COMMANDS, panel] });
  assert.deepEqual(names(withPanel), ['user:keys/tasks']);
});

test('a keys file loads once a panel adds the command it names, and is skipped again once it goes', async t => {
  const r = await rig(t);
  await put(r.user, 'keys/tasks.json', '{ "bindings": { "list": { "t": "tasks.add" } } }');
  const commands = new Map(CORE_COMMANDS.map(entry => [entry.id, entry]));
  const sets: string[][] = [];
  const loader = await r.open('unwatched', {
    commands,
    onChange: (_lines, set) => sets.push(set.blocks.map(b => b.path)),
  });
  assert.deepEqual(names(loader), []);
  commands.set('tasks.add', { id: 'tasks.add', label: 'Add a task', contexts: ['list'] });
  assert.deepEqual(await loader.refresh(), []);
  assert.deepEqual(names(loader), ['user:keys/tasks']);
  commands.delete('tasks.add');
  await loader.refresh();
  assert.deepEqual(names(loader), []);
  await loader.refresh();
  assert.deepEqual(sets, [['keys/tasks.json'], []]);
});
