import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import test, { type TestContext } from 'node:test';
import { BlockChange, BlockPreviewResult, type BlocksSnapshot, type Frame } from '@aplos/contract';
import { nodeBlockFiles } from '../../../../apps/desktop/src/host/blocks/files';
import { BUNDLED_DEFAULT_PATHS, bundledDefaults } from '../../src/blocks/live/defaults';
import { openBlocksService } from '../../src/blocks/live/service';
import type { CompiledBlocks, LoadedBlocks } from '../../src/blocks/resolve';
import { laneExtensions } from '../../src/index';
import { openStore } from '../../src/store';
import { framesOf, testEngine } from '../runtime.helpers';
import { T0, tempDb } from '../store/helpers';

const DEFAULTS = join(import.meta.dirname, '..', '..', 'src', 'blocks', 'defaults');
const SOCCER = '{ "title": "Soccer", "match": { "sender": "coach@club.example" } }\n';

const endings = new WeakMap<TestContext, (() => unknown)[]>();

/**
 * Runs `step` when the test ends, newest first, so a service stops watching a folder before the folder is removed.
 * `t.after` runs oldest first and skips the rest once one throws: removing a folder the service is still writing
 * fails, the service is never closed, and its watcher keeps the file's process alive until CI cancels the job.
 */
function atEnd(t: TestContext, step: () => unknown) {
  let steps = endings.get(t);
  if (!steps) {
    const list: (() => unknown)[] = [];
    endings.set(t, list);
    t.after(async () => {
      for (const next of list.reverse()) await next();
    });
    steps = list;
  }
  steps.push(step);
}

async function userFolder(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'aplos-live-blocks-'));
  atEnd(t, () => rm(root, { recursive: true, force: true }));
  return root;
}

async function put(root: string, path: string, text: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

/** Waits for a watcher-driven result: file events arrive on their own time. */
async function until<T>(get: () => T | undefined | Promise<T | undefined>, ms = 5_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await get();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 25));
  }
}

async function engineOver(t: TestContext, root: string) {
  // The lanes' writers too, so Settings/set can pick a theme.
  const file = tempDb();
  const store = openStore(file.open(), { now: () => T0, extensions: laneExtensions() });
  const rig = await testEngine({ store, ports: { blockFiles: { user: nodeBlockFiles(root) } } });
  atEnd(t, async () => {
    await rig.cleanup();
    store.close();
    file.cleanup();
  });
  const session = rig.engine.connect();
  const call = <T>(method: string, args: unknown) =>
    session.call(method as never, args as never) as Promise<T>;
  return { session, call, read: () => call<BlocksSnapshot>('Blocks/read', {}) };
}

const named = (snapshot: BlocksSnapshot, name: string) =>
  snapshot.blocks.find(block => block.name === name);

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? filesUnder(path) : [relative(DEFAULTS, path)];
  });
}

test('the bundled defaults are exactly the files in blocks/defaults', () => {
  const onDisk = filesUnder(DEFAULTS).map(path => path.split(sep).join('/'));
  assert.deepEqual([...BUNDLED_DEFAULT_PATHS].sort(), onDisk.sort());
});

test('Blocks/read lists our defaults, read-only, when your folder is empty', async t => {
  const { read } = await engineOver(t, await userFolder(t));
  const snapshot = await read();
  assert.equal(named(snapshot, 'needsYou')?.origin, 'ours');
  assert.ok(named(snapshot, 'needsYou')?.summary);
  assert.deepEqual(snapshot.broken, []);
  assert.equal(snapshot.theme, undefined, 'Paper, ours, runs: no theme colours cross');
  await assert.rejects(bundledDefaults().write('sections/x.json', '{}'), /readOnly/);
});

test('an external edit reaches subscribe as a Blocks/changed frame', async t => {
  const root = await userFolder(t);
  const { session, read } = await engineOver(t, root);
  const frames: Frame[] = framesOf(session);
  await read();
  await put(root, 'sections/Soccer.json', SOCCER);
  const changed = await until(() =>
    frames.find(
      (f): f is Extract<Frame, { frame: 'Blocks/changed' }> =>
        f.frame === 'Blocks/changed' && named(f.snapshot, 'Soccer') !== undefined,
    ),
  );
  assert.equal(named(changed.snapshot, 'Soccer')?.origin, 'yours');
  assert.equal(named(changed.snapshot, 'Soccer')?.title, 'Soccer');
});

type BlocksFrame = Extract<Frame, { frame: 'Blocks/changed' }>;
const blocksFrames = (frames: readonly Frame[]) =>
  frames.filter((f): f is BlocksFrame => f.frame === 'Blocks/changed');

test("an outside edit's frame carries its line and Undo; Aplos's own writes carry none", async t => {
  const root = await userFolder(t);
  const { session, call, read } = await engineOver(t, root);
  const frames: Frame[] = framesOf(session);
  await read();
  await put(root, 'sections/Soccer.json', SOCCER);
  const added = await until(() => blocksFrames(frames).find(f => f.changes?.length));
  const soccer = { kind: 'section', name: 'Soccer' };
  assert.deepEqual(
    added.changes?.map(c => [c.line, c.ref]),
    [['New section Soccer.', soccer]],
  );
  const undo = added.changes?.[0]?.undo;
  assert.ok(undo, 'a new file can be undone');
  const seen = blocksFrames(frames).length;
  const undone = await call<{ ok: boolean }>('Blocks/restore', { ref: soccer, versionId: undo });
  assert.equal(undone.ok, true);
  assert.equal(existsSync(join(root, 'sections/Soccer.json')), false, 'Undo removes the new file');
  await call('Blocks/save', { ref: soccer, text: SOCCER });
  await until(async () => (named(await read(), 'Soccer') ? true : undefined));
  await new Promise(r => setTimeout(r, 300));
  const own = blocksFrames(frames).slice(seen);
  assert.ok(own.length >= 2, 'the restore and the save each sent a frame');
  assert.deepEqual(
    own.filter(f => f.changes),
    [],
    'no line for what Aplos wrote itself',
  );
});

test('a broken or badly named outside edit marks problem true and clamps long lines', async t => {
  const root = await userFolder(t);
  const { session, read } = await engineOver(t, root);
  const frames: Frame[] = framesOf(session);
  await read();

  // Badly named file: skipped with problem: true and no undo.
  await put(root, 'sections/My Soccer.json', SOCCER);
  const badName = await until(() => blocksFrames(frames).find(f => f.changes?.length));
  const badChange = BlockChange.parse(badName.changes?.[0]);
  assert.equal(badChange.problem, true);
  assert.equal(badChange.undo, undefined);

  // Broken block file whose validation reason is very long: problem: true and clamped to <= 2000 chars.
  const seen = blocksFrames(frames).length;
  const hugeBadKey = 'x'.repeat(2_500);
  await put(root, 'sections/Broken.json', JSON.stringify({ title: 'Broken', [hugeBadKey]: 1 }));
  const broken = await until(() =>
    blocksFrames(frames)
      .slice(seen)
      .find(f => f.changes?.length),
  );
  const brokenChange = BlockChange.parse(broken.changes?.[0]);
  assert.equal(brokenChange.problem, true);
  assert.ok(brokenChange.undo, 'a broken file with a valid name can be undone');
  assert.ok(brokenChange.line.length <= 2_000);
});

test('Reset restores the default and keeps your copy for restore', async t => {
  const root = await userFolder(t);
  const { call, read } = await engineOver(t, root);
  await read();
  const ours = JSON.parse(await readFile(join(DEFAULTS, 'sections/needsYou.json'), 'utf8'));
  await put(root, 'sections/needsYou.json', JSON.stringify({ ...ours, title: 'Needs me' }));
  await until(async () =>
    named(await read(), 'needsYou')?.origin === 'edited' ? true : undefined,
  );
  const ref = { kind: 'section', name: 'needsYou' };
  const reset = await call<{ ok: boolean; kept?: string }>('Blocks/reset', { ref });
  assert.equal(reset.ok, true);
  assert.ok(reset.kept);
  assert.equal(existsSync(join(root, 'sections/needsYou.json')), false);
  const after = named(await read(), 'needsYou');
  assert.equal(after?.origin, 'ours');
  assert.equal(after?.title, ours.title);
  const { versions } = await call<{ versions: { id: string; summary?: string }[] }>(
    'Blocks/history',
    { ref },
  );
  assert.equal(versions[0]?.id, reset.kept);
  assert.ok(versions[0]?.summary);
  const restored = await call<{ ok: boolean }>('Blocks/restore', { ref, versionId: reset.kept });
  assert.equal(restored.ok, true);
  assert.equal(named(await read(), 'needsYou')?.origin, 'edited');
});

test('Reset of a block with no default answers a plain reason', async t => {
  const root = await userFolder(t);
  await put(root, 'sections/Soccer.json', SOCCER);
  const { call } = await engineOver(t, root);
  const ref = { kind: 'section', name: 'Soccer' };
  assert.deepEqual(await call('Blocks/reset', { ref }), {
    ok: false,
    reason: 'There is no default with that name.',
  });
  assert.deepEqual(await call('Blocks/restore', { ref, versionId: 'nope' }), {
    ok: false,
    reason: 'That earlier version is gone.',
  });
});

test('broken files show their reasons and what runs instead, and Home keeps the rest', async t => {
  const root = await userFolder(t);
  await put(root, 'sections/needsYou.json', '{ "match": { "job": "ask" ');
  await put(root, 'sections/Soccer.json', '{ "match": { "colour": "red" } }');
  await put(root, 'sections/My Soccer.json', SOCCER);
  const { read } = await engineOver(t, root);
  const snapshot = await read();
  const broken = new Map(snapshot.broken.map(b => [b.name, b]));
  assert.equal(broken.get('needsYou')?.fallback, 'ours');
  assert.match(broken.get('needsYou')?.reason ?? '', /\S/);
  assert.equal(broken.get('Soccer')?.fallback, 'none');
  assert.match(broken.get('Soccer')?.reason ?? '', /colour/);
  assert.match(broken.get('My Soccer')?.reason ?? '', /\S/);
  assert.equal(named(snapshot, 'needsYou')?.origin, 'ours');
  assert.equal(named(snapshot, 'Soccer'), undefined);
});

const THEME = {
  light: { '--accent': '#1f5f8b', '--selection': '#1f5f8b2e' },
  night: { '--accent': '#7fb6dd' },
};

const ZINC = { light: { '--accent': '#3d5a73' }, night: {} };

/** `appearance.theme` through Settings/set, and the Blocks/changed frame it brings. */
async function pickTheme(
  rig: Awaited<ReturnType<typeof engineOver>>,
  frames: Frame[],
  theme: string | null,
) {
  const before = frames.length;
  await rig.call('Settings/set', {
    opId: `pick-${theme}-${before}`,
    patch: { appearance: { theme } },
  });
  const frame = await until(() => frames.slice(before).find(f => f.frame === 'Blocks/changed'));
  return (frame as Extract<Frame, { frame: 'Blocks/changed' }>).snapshot;
}

test('a theme of your own runs only once Settings picks it', async t => {
  const root = await userFolder(t);
  await put(root, 'themes/harbor.json', JSON.stringify(THEME));
  const rig = await engineOver(t, root);
  const frames = framesOf(rig.session);
  assert.equal((await rig.read()).theme, undefined, 'not picked: Paper');
  assert.deepEqual((await pickTheme(rig, frames, 'harbor')).theme, { name: 'harbor', ...THEME });
  assert.deepEqual((await rig.read()).theme, { name: 'harbor', ...THEME });
});

test('no pick runs your edit of Paper', async t => {
  const root = await userFolder(t);
  await put(root, 'themes/paper.json', JSON.stringify(THEME));
  const rig = await engineOver(t, root);
  assert.deepEqual((await rig.read()).theme, { name: 'paper', ...THEME });
});

test('switching the pick moves the theme, and none is Paper again', async t => {
  const root = await userFolder(t);
  await put(root, 'themes/harbor.json', JSON.stringify(THEME));
  await put(root, 'themes/zinc.json', JSON.stringify(ZINC));
  const rig = await engineOver(t, root);
  const frames = framesOf(rig.session);
  await rig.read();
  assert.equal((await pickTheme(rig, frames, 'harbor')).theme?.name, 'harbor');
  assert.deepEqual((await pickTheme(rig, frames, 'zinc')).theme, { name: 'zinc', ...ZINC });
  assert.equal((await pickTheme(rig, frames, null)).theme, undefined);
});

test('deleting the picked theme falls back to Paper', async t => {
  const root = await userFolder(t);
  await put(root, 'themes/harbor.json', JSON.stringify(THEME));
  const rig = await engineOver(t, root);
  const frames = framesOf(rig.session);
  await rig.read();
  assert.equal((await pickTheme(rig, frames, 'harbor')).theme?.name, 'harbor');
  await rm(join(root, 'themes/harbor.json'));
  await until(async () => ((await rig.read()).theme === undefined ? true : undefined));
  assert.equal(named(await rig.read(), 'harbor'), undefined);
});

test('a picked theme that fails the contrast check is Paper, with its reason in broken', async t => {
  const root = await userFolder(t);
  await put(
    root,
    'themes/low-ink.json',
    JSON.stringify({ light: { '--keycap-ink': '#7a7a7a' }, night: {} }),
  );
  const rig = await engineOver(t, root);
  const frames = framesOf(rig.session);
  await rig.read();
  const snapshot = await pickTheme(rig, frames, 'low-ink');
  assert.equal(snapshot.theme, undefined);
  const broken = snapshot.broken.find(b => b.name === 'low-ink');
  assert.equal(broken?.kind, 'theme');
  assert.match(broken?.reason ?? '', /contrast/);
});

test('without a block folder Blocks/* answer unavailable', async t => {
  const rig = await testEngine();
  t.after(() => rig.cleanup());
  await assert.rejects(rig.engine.connect().call('Blocks/read', {}), /not running yet/);
});

test('every compiled change reaches the record hook', async t => {
  const root = await userFolder(t);
  const compiled: CompiledBlocks[] = [];
  const loaded: LoadedBlocks[] = [];
  const service = await openBlocksService({
    user: nodeBlockFiles(root),
    defaults: bundledDefaults(),
    clock: { now: () => Date.UTC(2026, 10, 30, 22) },
    onCompiled: (c, l) => {
      compiled.push(c);
      loaded.push(l);
    },
  });
  atEnd(t, () => service.close());
  await put(root, 'sections/Soccer.json', SOCCER);
  const last = await until(() =>
    compiled.find(
      c => c.sections.some(s => s.name === 'Soccer') || c.missingFromHome.includes('Soccer'),
    ),
  );
  assert.ok(last.sections.length > 0);
  const from = loaded[compiled.indexOf(last)];
  assert.ok(
    from?.sections.some(s => s.name === 'Soccer'),
    'the blocks it was compiled from come with it',
  );
});

test('compare shows your copy beside our update, and keepMine stops saying it changed', async t => {
  const root = await userFolder(t);
  const defaultsRoot = await userFolder(t);
  const ours = await readFile(join(DEFAULTS, 'sections/needsYou.json'), 'utf8');
  await put(defaultsRoot, 'sections/needsYou.json', ours);
  const open = () =>
    openBlocksService({
      user: nodeBlockFiles(root),
      defaults: nodeBlockFiles(defaultsRoot, { readOnly: true }),
      clock: { now: () => Date.UTC(2026, 10, 30, 22) },
    });
  const mine = JSON.stringify({ ...JSON.parse(ours), title: 'Needs me' });
  const first = await open();
  atEnd(t, () => first.close());
  await put(root, 'sections/needsYou.json', mine);
  await until(async () =>
    named(await first.read(), 'needsYou')?.origin === 'edited' ? true : undefined,
  );
  await first.close();
  const updated = JSON.stringify({ ...JSON.parse(ours), title: 'Needs you now' });
  await put(defaultsRoot, 'sections/needsYou.json', updated);
  const service = await open();
  atEnd(t, () => service.close());
  const ref = { kind: 'section', name: 'needsYou' } as const;
  assert.equal(named(await service.read(), 'needsYou')?.originalUpdated, true);
  assert.deepEqual(await service.compare(ref), { mine, ours: updated });
  assert.equal(await service.compare({ kind: 'section', name: 'Soccer' }), undefined);
  assert.deepEqual(await service.keepMine(ref), { ok: true });
  const kept = named(await service.read(), 'needsYou');
  assert.equal(kept?.origin, 'edited');
  assert.ok(!kept?.originalUpdated);
  assert.equal((await service.keepMine({ kind: 'section', name: 'Soccer' })).ok, false);
});

test('Blocks/compare answers notFound when you have no copy', async t => {
  const { call } = await engineOver(t, await userFolder(t));
  await assert.rejects(
    call('Blocks/compare', { ref: { kind: 'section', name: 'needsYou' } }),
    /no copy of yours/,
  );
});

test('Blocks/preview validates without writing, and Blocks/save writes with history and Undo', async t => {
  const root = await userFolder(t);
  const { call, read } = await engineOver(t, root);
  const ref = { kind: 'section', name: 'Soccer' } as const;

  const bad = await call<{ ok: false; reason: string }>('Blocks/preview', {
    ref,
    text: '{"title": "Soccer", "match": { "sender": 42 }}',
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.reason.length > 0);
  assert.equal(existsSync(join(root, 'sections/Soccer.json')), false);

  const preview = await call<{
    ok: true;
    summary: string;
    details: string[];
    speed: string;
  }>('Blocks/preview', { ref, text: SOCCER });
  assert.equal(preview.ok, true);
  assert.match(preview.summary, /coach@club\.example/);
  assert.equal(preview.speed, 'immediate');
  assert.equal(existsSync(join(root, 'sections/Soccer.json')), false);

  const added = await call<{ ok: true; kept?: string }>('Blocks/save', { ref, text: SOCCER });
  assert.equal(added.ok, true);
  assert.ok(added.kept);
  assert.equal(existsSync(join(root, 'sections/Soccer.json')), true);
  assert.equal(named(await read(), 'Soccer')?.origin, 'yours');

  const history = await call<{ versions: { id: string }[] }>('Blocks/history', { ref });
  assert.ok(history.versions.some(v => v.id === added.kept));

  const undone = await call<{ ok: boolean }>('Blocks/restore', { ref, versionId: added.kept });
  assert.equal(undone.ok, true);
  assert.equal(existsSync(join(root, 'sections/Soccer.json')), false);
  assert.equal(named(await read(), 'Soccer'), undefined);
});

test('Blocks/save writes your copy of ours or a new block, and its kept version undoes it', async t => {
  const root = await userFolder(t);
  const { call, read } = await engineOver(t, root);
  await read();
  const shipping = { kind: 'treatment', name: 'shipping' };
  const line = '{ "match": { "kind": "shipping" }, "shape": "line" }\n';
  const saved = await call<{ ok: boolean; kept?: string }>('Blocks/save', {
    ref: shipping,
    text: line,
  });
  assert.equal(saved.ok, true);
  assert.equal(await readFile(join(root, 'treatments/shipping.json'), 'utf8'), line);
  assert.equal(named(await read(), 'shipping')?.origin, 'edited');
  const promos = { kind: 'section', name: 'promos' };
  const section = '{ "title": "Promos", "match": { "kind": "promo" } }\n';
  const added = await call<{ ok: boolean; kept?: string }>('Blocks/save', {
    ref: promos,
    text: section,
  });
  assert.equal(added.ok, true);
  assert.equal(named(await read(), 'promos')?.origin, 'yours');
  assert.ok(saved.kept, 'the save can be undone');
  const undone = await call<{ ok: boolean }>('Blocks/restore', {
    ref: shipping,
    versionId: saved.kept,
  });
  assert.equal(undone.ok, true);
  assert.equal(named(await read(), 'shipping')?.origin, 'ours');
});

test('Blocks/save refuses a file that is not a block, with a plain reason, and writes nothing', async t => {
  const root = await userFolder(t);
  const { call } = await engineOver(t, root);
  const ref = { kind: 'treatment', name: 'shipping' };
  const refused = await call<{ ok: boolean; reason?: string }>('Blocks/save', {
    ref,
    text: '{ "shape": 3 }',
  });
  assert.equal(refused.ok, false);
  assert.match(refused.reason ?? '', /^Not saved: /);
  assert.equal(existsSync(join(root, 'treatments/shipping.json')), false);
});

test('Blocks/preview clamps long valid summaries to fit the BlockPreviewResult schema', async t => {
  const root = await userFolder(t);
  const { call } = await engineOver(t, root);
  const senders = Array.from({ length: 120 }, (_, i) => `member-${i}@long-club-name.example`);
  const text = JSON.stringify({ title: 'Big Club', match: { sender: senders } });
  const raw = await call<unknown>('Blocks/preview', {
    ref: { kind: 'section', name: 'BigClub' },
    text,
  });
  const parsed = BlockPreviewResult.parse(raw);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.ok(parsed.summary.length <= 2_000);
    assert.ok(parsed.summary.endsWith('…'));
  }
});

test('Blocks/preview reports immediate for fixed/job matches, batched only for topic, and none for non-match blocks', async t => {
  const root = await userFolder(t);
  const { call } = await engineOver(t, root);

  const cases: ReadonlyArray<{
    label: string;
    ref: { kind: string; name: string };
    text: string;
    expected: 'immediate' | 'batched' | 'none';
  }> = [
    {
      label: 'sender match is immediate',
      ref: { kind: 'rule', name: 'archive-shop' },
      text: JSON.stringify({ match: { sender: 'shop.example' }, actions: [{ do: 'archive' }] }),
      expected: 'immediate',
    },
    {
      label: 'job match is immediate (stored on record, moved by fast redo)',
      ref: { kind: 'section', name: 'Receipts' },
      text: JSON.stringify({ title: 'Receipts', match: { job: 'record' } }),
      expected: 'immediate',
    },
    {
      label: 'topic match is batched (waits for slow AI pass)',
      ref: { kind: 'section', name: 'Soccer' },
      text: JSON.stringify({ title: 'Soccer', match: { topic: 'youth soccer' } }),
      expected: 'batched',
    },
    {
      label: 'job + topic match is batched because of topic',
      ref: { kind: 'treatment', name: 'soccer-brief' },
      text: JSON.stringify({
        match: { job: 'update', topic: 'youth soccer' },
        shape: 'line',
      }),
      expected: 'batched',
    },
    {
      label: 'theme block has speed none',
      ref: { kind: 'theme', name: 'warm' },
      text: JSON.stringify({ light: { '--paper': '#f7f5f0' }, night: { '--paper': '#1b1a18' } }),
      expected: 'none',
    },
    {
      label: 'home order block has speed none',
      ref: { kind: 'home', name: 'home' },
      text: JSON.stringify({ sections: ['needsYou', 'updates'] }),
      expected: 'none',
    },
  ];

  for (const c of cases) {
    const raw = await call<unknown>('Blocks/preview', { ref: c.ref, text: c.text });
    const parsed = BlockPreviewResult.parse(raw);
    assert.equal(parsed.ok, true, c.label);
    if (parsed.ok) {
      assert.equal(parsed.speed, c.expected, c.label);
    }
  }
});
