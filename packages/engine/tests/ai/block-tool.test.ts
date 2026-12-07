import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  BLOCK_TOOL,
  runBlockTool,
  toolReply,
  undoBlockWrite,
  type BlockToolDeps,
  type BlockToolResult,
} from '../../src/ai/impl/block-tool/tool';
import { openBlockLoader, type BlockLoader } from '../../src/blocks/loader';
import { nodeBlockFiles } from '../blocks/node-files';

/*
 * The sidebar agent's block-writing tool (RETHINK.md Part 3 items 15, 22, 27, 28) on the real block loader and schema
 * check, over a temp data folder and a read-only temp folder standing in for our defaults.
 */

const T0 = Date.UTC(2026, 11, 1, 9, 30);

interface Rig {
  deps: BlockToolDeps;
  loader: BlockLoader;
  mine: string;
  ours: string;
  run(args: object): Promise<BlockToolResult>;
  read(root: string, path: string): string | undefined;
  history(): string[];
}

const NEEDS_YOU = `${JSON.stringify({ title: 'Needs you', match: { job: 'ask' } }, null, 2)}\n`;

function readAt(root: string, path: string): string | undefined {
  try {
    return readFileSync(join(root, ...path.split('/')), 'utf8');
  } catch {
    return undefined;
  }
}

async function rig(t: { after: (fn: () => Promise<void> | void) => void }): Promise<Rig> {
  const mine = mkdtempSync(join(tmpdir(), 'aplos-blocks-mine-'));
  const ours = mkdtempSync(join(tmpdir(), 'aplos-blocks-ours-'));
  mkdirSync(join(ours, 'sections'));
  writeFileSync(join(ours, 'sections', 'needs-you.json'), NEEDS_YOU);
  writeFileSync(join(ours, 'home.json'), '{ "sections": ["needs-you"] }\n');
  let now = T0;
  const user = nodeBlockFiles(mine);
  const loader = await openBlockLoader({
    user,
    defaults: nodeBlockFiles(ours, { readOnly: true }),
    clock: { now: () => now++ },
  });
  // One hook, in this order: the loader stops watching before its folders go.
  t.after(async () => {
    await loader.close();
    rmSync(mine, { recursive: true, force: true });
    rmSync(ours, { recursive: true, force: true });
  });
  const deps: BlockToolDeps = { loader, user };
  const history = () =>
    readdirSync(join(mine, '.history'), { recursive: true, encoding: 'utf8' }).sort();
  return {
    deps,
    loader,
    mine,
    ours,
    run: args => runBlockTool(JSON.stringify(args), deps),
    read: readAt,
    history,
  };
}

function done(result: BlockToolResult): Extract<BlockToolResult, { ok: true }> {
  assert.ok(result.ok, result.ok ? '' : result.reason);
  return result;
}

function undoOf(result: BlockToolResult): string {
  const { undo } = done(result);
  assert.ok(undo !== undefined, 'the change can be undone');
  return undo;
}

const SOCCER = { title: 'Soccer', match: { topic: "my kid's soccer team" } };
const parsed = (text: string | undefined) => JSON.parse(text ?? 'null') as unknown;

test('a new section is checked, written, and answered with one line and Undo', async t => {
  const r = await rig(t);
  const made = await r.run({ action: 'create', kind: 'section', name: 'Soccer', block: SOCCER });
  assert.equal(done(made).line, 'New section Soccer. Undo');
  assert.equal(toolReply(made), 'New section Soccer.');
  assert.deepEqual(parsed(r.read(r.mine, 'sections/Soccer.json')), SOCCER);
  const undone = await undoBlockWrite(undoOf(made), r.deps);
  assert.deepEqual(undone, { ok: true, line: 'Removed section Soccer.' });
  assert.equal(r.read(r.mine, 'sections/Soccer.json'), undefined);
  assert.ok(r.history().some(file => file.startsWith('sections/Soccer.')));
});

test('a block that fails its schema is refused with the reason and nothing is written', async t => {
  const r = await rig(t);
  const block = { title: 'Soccer' };
  const result = await r.run({ action: 'create', kind: 'section', name: 'Soccer', block });
  assert.equal(result.ok, false);
  assert.match(toolReply(result), /^Refused\. Not saved: .*match/);
  const rule = { match: { job: 'ask' }, actions: [{ do: 'send' }] };
  const sends = await r.run({ action: 'create', kind: 'rule', name: 'Send', block: rule });
  assert.equal(sends.ok, false);
  assert.equal(r.read(r.mine, 'sections/Soccer.json'), undefined);
  assert.equal(r.read(r.mine, 'rules/Send.json'), undefined);
});

test('an edit keeps the old file in .history/ and Undo copies it back', async t => {
  const r = await rig(t);
  done(await r.run({ action: 'create', kind: 'section', name: 'Soccer', block: SOCCER }));
  const before = r.read(r.mine, 'sections/Soccer.json');
  const block = { ...SOCCER, title: 'Soccer team' };
  const edit = await r.run({ action: 'edit', kind: 'section', name: 'Soccer', block });
  assert.equal(done(edit).line, 'Changed section Soccer. Undo');
  await undoBlockWrite(undoOf(edit), r.deps);
  assert.equal(r.read(r.mine, 'sections/Soccer.json'), before);
  const same = await r.run({ action: 'edit', kind: 'section', name: 'Soccer', block: SOCCER });
  assert.match(toolReply(same), /already says that/);
});

test('editing one of our defaults writes your copy and never touches ours; Undo removes your copy', async t => {
  const r = await rig(t);
  const block = { title: 'Needs you', match: { job: 'ask', writtenTo: true } };
  const edit = await r.run({ action: 'edit', kind: 'section', name: 'needs-you', block });
  assert.equal(done(edit).line, 'Changed section needs-you. Undo');
  assert.deepEqual(parsed(r.read(r.mine, 'sections/needs-you.json')), block);
  await undoBlockWrite(undoOf(edit), r.deps);
  assert.equal(r.read(r.mine, 'sections/needs-you.json'), undefined);
  assert.equal(r.read(r.ours, 'sections/needs-you.json'), NEEDS_YOU);
});

test('deleting your copy of a default brings ours back; ours alone cannot be deleted', async t => {
  const r = await rig(t);
  const refused = await r.run({ action: 'delete', kind: 'section', name: 'needs-you' });
  assert.match(toolReply(refused), /one of Aplos's own and cannot be deleted; edit it instead/);
  const block = { title: 'Needs you', match: { job: 'ask', writtenTo: true } };
  done(await r.run({ action: 'edit', kind: 'section', name: 'needs-you', block }));
  const reset = await r.run({ action: 'delete', kind: 'section', name: 'needs-you' });
  assert.equal(done(reset).line, 'Section needs-you is back to the default. Undo');
  assert.equal(r.read(r.mine, 'sections/needs-you.json'), undefined);
  assert.equal(r.read(r.ours, 'sections/needs-you.json'), NEEDS_YOU);
  await undoBlockWrite(undoOf(reset), r.deps);
  assert.deepEqual(parsed(r.read(r.mine, 'sections/needs-you.json')), block);
});

test('a deleted block of yours is kept in .history/ and Undo puts it back', async t => {
  const r = await rig(t);
  const block = { match: { sender: 'news@shop.example' }, actions: [{ do: 'archive' }] };
  done(await r.run({ action: 'create', kind: 'rule', name: 'ShopNews', block }));
  const gone = await r.run({ action: 'delete', kind: 'rule', name: 'ShopNews' });
  assert.equal(done(gone).line, 'Removed rule ShopNews. Undo');
  assert.equal(r.read(r.mine, 'rules/ShopNews.json'), undefined);
  await undoBlockWrite(undoOf(gone), r.deps);
  assert.deepEqual(parsed(r.read(r.mine, 'rules/ShopNews.json')), block);
});

test('the home file is one file with no name', async t => {
  const r = await rig(t);
  const block = { sections: ['Soccer', 'needs-you'] };
  const order = await r.run({ action: 'edit', kind: 'home', block });
  assert.equal(done(order).line, 'Changed the Home order. Undo');
  assert.deepEqual(parsed(r.read(r.mine, 'home.json')), block);
  const reset = await r.run({ action: 'delete', kind: 'home' });
  assert.equal(done(reset).line, 'The Home order is back to the default. Undo');
});

test('panels, bad names, bad arguments and wrong actions are refused with a reason', async t => {
  const r = await rig(t);
  const reason = async (args: unknown) => {
    const text = typeof args === 'string' ? args : JSON.stringify(args);
    const result = await runBlockTool(text, r.deps);
    assert.equal(result.ok, false);
    return result.ok ? '' : result.reason;
  };
  const section = (name: string, block?: object) => ({
    action: 'create',
    kind: 'section',
    name,
    block,
  });
  assert.match(
    await reason({ action: 'create', kind: 'panel', name: 'x', block: {} }),
    /coding agent/,
  );
  assert.match(await reason(section('../x', SOCCER)), /name must be/);
  assert.match(await reason('{not json'), /not a JSON object/);
  assert.match(await reason({ action: 'send', kind: 'rule', name: 'x' }), /action must be/);
  assert.match(await reason(section('x')), /needs the whole block/);
  assert.match(await reason(section('needs-you', SOCCER)), /already/);
  const edit = { action: 'edit', kind: 'section', name: 'nope', block: SOCCER };
  assert.match(await reason(edit), /create it instead/);
  assert.match(await reason({ action: 'delete', kind: 'theme', name: 'nope' }), /no theme nope/);
  assert.equal(r.read(r.mine, 'sections/x.json'), undefined);
});

test('an Undo that is not an earlier version is refused', async t => {
  const r = await rig(t);
  const result = await undoBlockWrite('sections/Soccer.json', r.deps);
  assert.deepEqual(result, { ok: false, reason: 'There was nothing to undo.' });
});

test('the tool offers every settings kind and never panels', () => {
  const props = BLOCK_TOOL.parameters.properties as Record<string, { enum?: string[] }>;
  assert.deepEqual(props.kind.enum, ['section', 'treatment', 'rule', 'theme', 'keys', 'home']);
  assert.deepEqual(props.action.enum, ['create', 'edit', 'delete']);
});

test('Undo of an older edit is refused once the block changed again, so the newer edit stays', async t => {
  const r = await rig(t);
  done(await r.run({ action: 'create', kind: 'section', name: 'Soccer', block: SOCCER }));
  const first = { ...SOCCER, title: 'Soccer team' };
  const second = { ...SOCCER, title: 'Soccer club' };
  const one = await r.run({ action: 'edit', kind: 'section', name: 'Soccer', block: first });
  const two = await r.run({ action: 'edit', kind: 'section', name: 'Soccer', block: second });
  const stale = await undoBlockWrite(undoOf(one), r.deps);
  assert.deepEqual(stale, {
    ok: false,
    reason:
      'Section Soccer changed again since, so this was not undone. Undo the newer change first.',
  });
  assert.deepEqual(parsed(r.read(r.mine, 'sections/Soccer.json')), second);
  done(await undoBlockWrite(undoOf(two), r.deps));
  assert.deepEqual(parsed(r.read(r.mine, 'sections/Soccer.json')), first);
  done(await undoBlockWrite(undoOf(one), r.deps));
  assert.deepEqual(parsed(r.read(r.mine, 'sections/Soccer.json')), SOCCER);
});

test('Undo is refused after an editor changed the block, even before the loader noticed', async t => {
  const r = await rig(t);
  const made = await r.run({ action: 'create', kind: 'section', name: 'Soccer', block: SOCCER });
  const mine = `${JSON.stringify({ ...SOCCER, title: 'Mine' })}\n`;
  writeFileSync(join(r.mine, 'sections', 'Soccer.json'), mine);
  const result = await undoBlockWrite(undoOf(made), r.deps);
  assert.equal(result.ok, false);
  assert.equal(r.read(r.mine, 'sections/Soccer.json'), mine);
});

test("a Settings reset between the tool's check and its Undo is kept, not undone", async t => {
  const r = await rig(t);
  const { loader } = r;
  const { user } = r.deps;
  const needs = { kind: 'section', name: 'needs-you' } as const;
  const mine = `${JSON.stringify({ title: 'Asks', match: { job: 'ask' } })}\n`;
  await loader.save(needs, mine);
  const asked = { title: 'Asked', match: { job: 'ask' } };
  const edit = await r.run({ action: 'edit', kind: 'section', name: 'needs-you', block: asked });
  let reset: Promise<unknown> | undefined;
  const deps: BlockToolDeps = {
    loader,
    user: {
      read: async path => {
        const text = await user.read(path);
        if (path === 'sections/needs-you.json') reset ??= loader.reset(needs);
        return text;
      },
    },
  };
  const result = await undoBlockWrite(undoOf(edit), deps);
  await reset;
  assert.deepEqual(result, {
    ok: false,
    reason:
      'Section needs-you changed again since, so this was not undone. Undo the newer change first.',
  });
  assert.equal(r.read(r.mine, 'sections/needs-you.json'), undefined, 'the reset stands');
});

test('a theme or keys file the loader would skip is refused with its reason and not kept', async t => {
  const r = await rig(t);
  const plain = { light: {}, night: {} };
  done(await r.run({ action: 'create', kind: 'theme', name: 'Calm', block: plain }));
  const unreadable = { light: { '--ink': '#ffffff', '--paper': '#ffffff' }, night: {} };
  const theme = await r.run({ action: 'edit', kind: 'theme', name: 'Calm', block: unreadable });
  assert.match(toolReply(theme), /^Refused\. Not saved: Theme Calm would be skipped: Light: --ink/);
  assert.deepEqual(parsed(r.read(r.mine, 'themes/Calm.json')), plain);
  const block = { bindings: { global: { x: 'mail.nothing' } } };
  const keys = await r.run({ action: 'create', kind: 'keys', name: 'Mine', block });
  assert.match(
    toolReply(keys),
    /^Refused\. Not saved: Keys Mine would be skipped: .*unknown command/,
  );
  assert.equal(r.read(r.mine, 'keys/Mine.json'), undefined);
});

test('putting back a skipped edit keeps a change made meanwhile, such as a reset', async t => {
  const r = await rig(t);
  const plain = { light: {}, night: {} };
  done(await r.run({ action: 'create', kind: 'theme', name: 'Calm', block: plain }));
  const { loader } = r.deps;
  const meanwhile = `${JSON.stringify({ light: { '--ink': '#111111' }, night: {} })}\n`;
  const deps: BlockToolDeps = {
    ...r.deps,
    loader: {
      ...loader,
      refresh: async () => {
        writeFileSync(join(r.mine, 'themes', 'Calm.json'), meanwhile);
        return loader.refresh();
      },
    },
  };
  const unreadable = { light: { '--ink': '#ffffff', '--paper': '#ffffff' }, night: {} };
  const args = { action: 'edit', kind: 'theme', name: 'Calm', block: unreadable };
  const theme = await runBlockTool(JSON.stringify(args), deps);
  assert.match(toolReply(theme), /^Refused\. Not saved: Theme Calm would be skipped/);
  assert.equal(r.read(r.mine, 'themes/Calm.json'), meanwhile);
});
