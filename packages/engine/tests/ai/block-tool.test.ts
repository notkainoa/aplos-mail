import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  BLOCK_TOOL,
  runBlockTool,
  toolReply,
  undoBlockWrite,
  type BlockToolDeps,
  type BlockToolResult,
} from '../../src/ai/impl/block-tool/tool';
import type { BlockFiles, CheckBlock } from '../../src/ai/impl/block-tool/ports';

/*
 * The sidebar agent's block-writing tool (RETHINK.md Part 3 items 15, 22, 27, 28) against a temp data folder and a
 * temp folder standing in for our read-only defaults. The schema check is a fake: the real one is the loader's.
 */

const T0 = Date.UTC(2026, 11, 1, 9, 30);

function nodeFiles(root: string): BlockFiles {
  const at = (path: string) => join(root, ...path.split('/'));
  return {
    list: async folder => {
      try {
        return readdirSync(at(folder));
      } catch {
        return [];
      }
    },
    read: async path => {
      try {
        return readFileSync(at(path), 'utf8');
      } catch {
        return null;
      }
    },
    write: async (path, text) => {
      mkdirSync(dirname(at(path)), { recursive: true });
      writeFileSync(at(path), text);
    },
    remove: async path => rmSync(at(path), { force: true }),
    watch: () => () => {},
  };
}

/** Refuses a section without a `match`, so the refusal path has a reason to pass on; everything else passes. */
const fakeCheck: CheckBlock = (kind, json) => {
  const block = JSON.parse(json) as Record<string, unknown>;
  if (kind === 'section' && typeof block.match !== 'object')
    return { ok: false, reason: '$: missing match' };
  return { ok: true, block: block as never };
};

interface Rig {
  deps: BlockToolDeps;
  mine: string;
  ours: string;
  checked: string[];
  run(args: object): Promise<BlockToolResult>;
  read(root: string, path: string): string | null;
  history(): string[];
}

const NEEDS_YOU = `${JSON.stringify({ title: 'Needs you', match: { job: 'ask' } }, null, 2)}\n`;

function rig(t: { after: (fn: () => void) => void }): Rig {
  const mine = mkdtempSync(join(tmpdir(), 'aplos-blocks-mine-'));
  const ours = mkdtempSync(join(tmpdir(), 'aplos-blocks-ours-'));
  t.after(() => rmSync(mine, { recursive: true, force: true }));
  t.after(() => rmSync(ours, { recursive: true, force: true }));
  mkdirSync(join(ours, 'sections'));
  writeFileSync(join(ours, 'sections', 'needs-you.json'), NEEDS_YOU);
  writeFileSync(join(ours, 'home.json'), '{ "sections": ["needs-you"] }\n');
  let now = T0;
  const checked: string[] = [];
  const check: CheckBlock = (kind, json) => {
    checked.push(kind);
    return fakeCheck(kind, json);
  };
  const deps: BlockToolDeps = {
    files: nodeFiles(mine),
    defaults: nodeFiles(ours),
    check,
    now: () => now++,
  };
  const read = (root: string, path: string) => {
    try {
      return readFileSync(join(root, ...path.split('/')), 'utf8');
    } catch {
      return null;
    }
  };
  const history = () =>
    readdirSync(join(mine, '.history'), { recursive: true, encoding: 'utf8' }).sort();
  return {
    deps,
    mine,
    ours,
    checked,
    run: args => runBlockTool(JSON.stringify(args), deps),
    read,
    history,
  };
}

function done(result: BlockToolResult): Extract<BlockToolResult, { ok: true }> {
  assert.ok(result.ok, result.ok ? '' : result.reason);
  return result;
}

const SOCCER = { title: 'Soccer', match: { topic: "my kid's soccer team" } };

test('a new section is checked, written, and answered with one line and Undo', async t => {
  const r = rig(t);
  const made = done(
    await r.run({ action: 'create', kind: 'section', name: 'soccer', block: SOCCER }),
  );
  assert.equal(made.line, 'New section Soccer. Undo');
  assert.deepEqual(r.checked, ['section']);
  assert.deepEqual(JSON.parse(r.read(r.mine, 'sections/soccer.json') ?? ''), SOCCER);
  assert.deepEqual(await undoBlockWrite(made.undo, r.deps), { ok: true, line: 'Undone.' });
  assert.equal(r.read(r.mine, 'sections/soccer.json'), null);
  assert.deepEqual(r.history(), ['sections', 'sections/soccer.2026-12-01T09-30-00-000Z.json']);
});

test('a block that fails its schema is refused with the reason and nothing is written', async t => {
  const r = rig(t);
  const result = await r.run({
    action: 'create',
    kind: 'section',
    name: 'soccer',
    block: { title: 'Soccer' },
  });
  assert.deepEqual(result, { ok: false, reason: 'Not saved: $: missing match' });
  assert.equal(toolReply(result), 'Refused. Not saved: $: missing match');
  assert.equal(r.read(r.mine, 'sections/soccer.json'), null);
});

test('an edit keeps the old file in .history/ and Undo copies it back', async t => {
  const r = rig(t);
  done(await r.run({ action: 'create', kind: 'section', name: 'soccer', block: SOCCER }));
  const before = r.read(r.mine, 'sections/soccer.json');
  const renamed = { ...SOCCER, title: 'Soccer team' };
  const edit = done(
    await r.run({ action: 'edit', kind: 'section', name: 'soccer', block: renamed }),
  );
  assert.equal(edit.line, 'Changed section Soccer team. Undo');
  assert.equal(r.read(r.mine, edit.undo.restore ?? ''), before);
  assert.ok(edit.undo.restore?.startsWith('.history/sections/soccer.'));
  assert.deepEqual(await undoBlockWrite(edit.undo, r.deps), { ok: true, line: 'Undone.' });
  assert.equal(r.read(r.mine, 'sections/soccer.json'), before);
});

test('editing one of our defaults writes your copy and never touches ours; Undo removes your copy', async t => {
  const r = rig(t);
  const mineToo = { title: 'Needs you', match: { job: 'ask', writtenTo: true } };
  const edit = done(
    await r.run({ action: 'edit', kind: 'section', name: 'needs-you', block: mineToo }),
  );
  assert.equal(edit.line, 'Changed section Needs you. Undo');
  assert.deepEqual(JSON.parse(r.read(r.mine, 'sections/needs-you.json') ?? ''), mineToo);
  assert.equal(r.read(r.ours, 'sections/needs-you.json'), NEEDS_YOU);
  assert.equal(edit.undo.restore, null);
  await undoBlockWrite(edit.undo, r.deps);
  assert.equal(r.read(r.mine, 'sections/needs-you.json'), null);
  assert.equal(r.read(r.ours, 'sections/needs-you.json'), NEEDS_YOU);
});

test('deleting your copy of a default brings ours back; ours alone cannot be deleted', async t => {
  const r = rig(t);
  const refused = await r.run({ action: 'delete', kind: 'section', name: 'needs-you' });
  assert.equal(refused.ok, false);
  assert.match(toolReply(refused), /one of Aplos's own and cannot be deleted; edit it instead/);
  const copy = { title: 'Needs you', match: { job: 'ask', writtenTo: true } };
  done(await r.run({ action: 'edit', kind: 'section', name: 'needs-you', block: copy }));
  const reset = done(await r.run({ action: 'delete', kind: 'section', name: 'needs-you' }));
  assert.equal(reset.line, "Section Needs you is back to Aplos's default. Undo");
  assert.equal(r.read(r.mine, 'sections/needs-you.json'), null);
  assert.equal(r.read(r.ours, 'sections/needs-you.json'), NEEDS_YOU);
  await undoBlockWrite(reset.undo, r.deps);
  assert.deepEqual(JSON.parse(r.read(r.mine, 'sections/needs-you.json') ?? ''), copy);
});

test('a deleted block of yours is kept in .history/ and Undo puts it back', async t => {
  const r = rig(t);
  const rule = { match: { sender: 'news@shop.example' }, actions: [{ do: 'archive' }] };
  done(await r.run({ action: 'create', kind: 'rule', name: 'shop-news', block: rule }));
  const gone = done(await r.run({ action: 'delete', kind: 'rule', name: 'shop-news' }));
  assert.equal(gone.line, 'Deleted rule shop-news. Undo');
  assert.equal(r.read(r.mine, 'rules/shop-news.json'), null);
  await undoBlockWrite(gone.undo, r.deps);
  assert.deepEqual(JSON.parse(r.read(r.mine, 'rules/shop-news.json') ?? ''), rule);
});

test('the home file is one file with no name', async t => {
  const r = rig(t);
  const order = done(
    await r.run({ action: 'edit', kind: 'home', block: { sections: ['soccer', 'needs-you'] } }),
  );
  assert.equal(order.line, 'Changed the Home order. Undo');
  assert.equal(toolReply(order), 'Changed the Home order.');
  assert.deepEqual(JSON.parse(r.read(r.mine, 'home.json') ?? ''), {
    sections: ['soccer', 'needs-you'],
  });
  const reset = done(await r.run({ action: 'delete', kind: 'home' }));
  assert.equal(reset.line, "The Home order is back to Aplos's default. Undo");
});

test('panels, bad names, bad arguments and wrong actions are refused with a reason', async t => {
  const r = rig(t);
  const reasons = async (args: unknown) => {
    const result = await runBlockTool(
      typeof args === 'string' ? args : JSON.stringify(args),
      r.deps,
    );
    assert.equal(result.ok, false);
    return result.ok ? '' : result.reason;
  };
  assert.match(
    await reasons({ action: 'create', kind: 'panel', name: 'x', block: {} }),
    /ask your coding agent/,
  );
  assert.match(
    await reasons({ action: 'create', kind: 'section', name: '../x', block: SOCCER }),
    /name must be/,
  );
  assert.match(await reasons('{not json'), /not a JSON object/);
  assert.match(await reasons({ action: 'send', kind: 'rule', name: 'x' }), /action must be/);
  assert.match(
    await reasons({ action: 'create', kind: 'section', name: 'x' }),
    /needs the whole block/,
  );
  assert.match(
    await reasons({ action: 'create', kind: 'section', name: 'needs-you', block: SOCCER }),
    /already/,
  );
  assert.match(
    await reasons({ action: 'edit', kind: 'section', name: 'nope', block: SOCCER }),
    /create it instead/,
  );
  assert.match(
    await reasons({ action: 'delete', kind: 'theme', name: 'nope' }),
    /There is no theme nope/,
  );
  assert.equal(r.read(r.mine, 'sections/x.json'), null);
});

test('Undo refuses when the file changed since, so a later edit is never lost', async t => {
  const r = rig(t);
  const made = done(
    await r.run({ action: 'create', kind: 'section', name: 'soccer', block: SOCCER }),
  );
  done(
    await r.run({
      action: 'edit',
      kind: 'section',
      name: 'soccer',
      block: { ...SOCCER, title: 'Kids' },
    }),
  );
  const result = await undoBlockWrite(made.undo, r.deps);
  assert.deepEqual(result, { ok: false, reason: 'The file changed since, so it was not undone.' });
  assert.equal(JSON.parse(r.read(r.mine, 'sections/soccer.json') ?? '').title, 'Kids');
});

test('the tool offers every settings kind and never panels', () => {
  const props = BLOCK_TOOL.parameters.properties as Record<string, { enum?: string[] }>;
  assert.deepEqual(props.kind.enum, ['section', 'treatment', 'rule', 'theme', 'keys', 'home']);
  assert.deepEqual(props.action.enum, ['create', 'edit', 'delete']);
});

test('an old Undo is refused after the block was recreated and deleted again', async t => {
  const r = rig(t);
  done(await r.run({ action: 'create', kind: 'section', name: 'soccer', block: SOCCER }));
  const first = done(await r.run({ action: 'delete', kind: 'section', name: 'soccer' }));
  done(await r.run({ action: 'create', kind: 'section', name: 'soccer', block: SOCCER }));
  done(await r.run({ action: 'delete', kind: 'section', name: 'soccer' }));
  const result = await undoBlockWrite(first.undo, r.deps);
  assert.deepEqual(result, { ok: false, reason: 'The file changed since, so it was not undone.' });
  assert.equal(r.read(r.mine, 'sections/soccer.json'), null);
});

test('an old Undo is refused after the same block was written again', async t => {
  const r = rig(t);
  const first = done(
    await r.run({ action: 'create', kind: 'section', name: 'soccer', block: SOCCER }),
  );
  done(await r.run({ action: 'delete', kind: 'section', name: 'soccer' }));
  done(await r.run({ action: 'create', kind: 'section', name: 'soccer', block: SOCCER }));
  assert.equal((await undoBlockWrite(first.undo, r.deps)).ok, false);
  assert.notEqual(r.read(r.mine, 'sections/soccer.json'), null);
});

test('several copies kept in the same moment stay in order', async t => {
  const r = rig(t);
  r.deps.now = () => T0;
  done(await r.run({ action: 'create', kind: 'section', name: 'soccer', block: SOCCER }));
  for (const title of ['A', 'B', 'C']) {
    done(
      await r.run({ action: 'edit', kind: 'section', name: 'soccer', block: { ...SOCCER, title } }),
    );
  }
  const last = done(
    await r.run({ action: 'edit', kind: 'section', name: 'soccer', block: SOCCER }),
  );
  assert.deepEqual(await undoBlockWrite(last.undo, r.deps), { ok: true, line: 'Undone.' });
  assert.equal(JSON.parse(r.read(r.mine, 'sections/soccer.json') ?? '').title, 'C');
});
