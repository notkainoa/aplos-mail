import test from 'node:test';
import assert from 'node:assert/strict';
import { Frame } from '@aplos/contract';
import type { AiChatTurn, AiTransport } from '../../src/ai/host';
import { NO_BLOCKS, useBlockTool, type AgentCliHost } from '../../src/ai/impl/agent';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeBlockFiles } from '../blocks/node-files';
import { blockRig } from './block-rig';
import { seedMail, stubTransport, world, type World } from './harness';

/*
 * `Agent/run`, `Agent/stop`, `Agent/write` and `Agent/undo` through the engine (S7c): a scripted fake model, a fake
 * coding-agent host and the real block loader on temp folders. No real provider, CLI or key.
 */

const SOCCER = {
  action: 'create',
  kind: 'section',
  name: 'soccer',
  block: { title: 'Soccer', match: { topic: 'soccer' } },
};

function scriptedTransport(turns: AiChatTurn[], extra: Partial<AgentCliHost> = {}): AiTransport {
  let i = 0;
  return {
    ...stubTransport({}),
    ...extra,
    chat: async () => turns[i++] ?? { content: 'Done.', toolCalls: [] },
  } as AiTransport;
}

type Progress = { runId: string; kind: string; [k: string]: unknown };

function progressOf(w: World, runId: string): Progress[] {
  return w.frames.filter(
    f => f.frame === 'progress' && (f as unknown as Progress).runId === runId,
  ) as unknown as Progress[];
}

async function untilDone(w: World, runId: string): Promise<Progress[]> {
  for (let i = 0; i < 200; i++) {
    const frames = progressOf(w, runId);
    if (frames.some(f => f.kind === 'done')) {
      for (const f of frames) assert.ok(Frame.safeParse(f).success, `a valid ${f.kind} frame`);
      return frames;
    }
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('the run never finished');
}

test("Agent/run on Aplos's agent: a block write streams its line and Undo id, then the answer", async () => {
  const w = await world(
    scriptedTransport([
      {
        content: '',
        toolCalls: [{ id: 'a', name: 'write_block', arguments: JSON.stringify(SOCCER) }],
      },
      { content: 'Soccer mail now has its own section.', toolCalls: [] },
    ]),
  );
  const files = await blockRig();
  useBlockTool(w.engine.services, files.deps);
  const { runId } = await w.call('Agent/run', {
    question: 'Put soccer mail in its own section',
    power: 'aplos',
  });
  const frames = await untilDone(w, runId);
  assert.ok(frames.every(f => (f as { source?: string }).source === 'agent'));
  const wrote = frames.find(f => f.kind === 'wrote')?.wrote as {
    line: string;
    undoId: string;
    kind: string;
    name: string;
    change: string;
  };
  assert.equal(wrote.line, 'New section soccer. Undo');
  assert.deepEqual([wrote.kind, wrote.name, wrote.change], ['section', 'soccer', 'create']);
  assert.equal((wrote as { title?: string }).title, 'Soccer');
  assert.ok(files.has('sections/soccer.json'), 'the block file is written');
  assert.equal(frames.find(f => f.kind === 'text')?.delta, 'Soccer mail now has its own section.');
  const undone = await w.call('Agent/undo', { undoId: wrote.undoId });
  assert.equal(undone.ok, true);
  assert.ok(!files.has('sections/soccer.json'), 'Undo removes the new block');
  const again = await w.call('Agent/undo', { undoId: wrote.undoId });
  assert.deepEqual(again, { ok: false, reason: 'There is nothing to undo.' });
  await w.engine.close();
});

test('Agent/write and the run refuse plainly while the host has given no block files', async () => {
  const w = await world(
    scriptedTransport([
      {
        content: '',
        toolCalls: [{ id: 'a', name: 'write_block', arguments: JSON.stringify(SOCCER) }],
      },
      { content: 'I could not change that.', toolCalls: [] },
    ]),
  );
  assert.deepEqual(await w.call('Agent/write', SOCCER as never), { ok: false, reason: NO_BLOCKS });
  const { runId } = await w.call('Agent/run', { question: 'Soccer section', power: 'aplos' });
  const frames = await untilDone(w, runId);
  assert.ok(!frames.some(f => f.kind === 'wrote'));
  await w.engine.close();
});

test('Agent/write writes one block with its line and an Undo id, as a Retry would', async () => {
  const w = await world(stubTransport({}));
  const files = await blockRig();
  useBlockTool(w.engine.services, files.deps);
  const out = await w.call('Agent/write', SOCCER as never);
  assert.equal(out.ok, true);
  assert.equal(out.line, 'New section soccer. Undo');
  assert.ok(out.undoId);
  const bad = await w.call('Agent/write', { action: 'create', kind: 'nonsense', name: 'x' });
  assert.equal(bad.ok, false);
  assert.ok(bad.reason && bad.reason.length > 0);
  await w.engine.close();
});

test('Agent/run on Claude Code with no coding-agent host ends with one plain reason', async () => {
  const w = await world(stubTransport({}));
  const { runId } = await w.call('Agent/run', { question: 'Hi', power: 'claudeCode' });
  const frames = await untilDone(w, runId);
  const error = frames.find(f => f.kind === 'error')?.problem as { message: string };
  assert.match(error.message, /Claude Code and Codex aren't available/);
  await w.engine.close();
});

test('Agent/run on Codex goes through the host, and Agent/stop aborts the run', async () => {
  let seen: { kind: string; prompt: string; tools: string[] } | undefined;
  const host: AgentCliHost = {
    agentCli: (kind, input) =>
      new Promise(resolve => {
        seen = { kind, prompt: input.prompt, tools: input.toolbox.specs.map(s => s.name) };
        input.emit({ type: 'text', text: 'Looking.' });
        input.signal.addEventListener('abort', () => resolve());
      }),
  };
  const w = await world(scriptedTransport([], host));
  const { runId } = await w.call('Agent/run', { question: 'What needs me?', power: 'codex' });
  for (let i = 0; i < 100 && !progressOf(w, runId).some(f => f.kind === 'text'); i++)
    await new Promise(r => setTimeout(r, 5));
  assert.equal(seen?.kind, 'codex');
  assert.match(seen!.prompt, /What needs me\?/);
  assert.ok(seen!.tools.includes('write_block') && seen!.tools.includes('ask_to_send'));
  assert.deepEqual(await w.call('Agent/stop', { runId }), { stopped: true });
  const frames = await untilDone(w, runId);
  assert.equal(frames.filter(f => f.kind === 'done').length, 1);
  assert.deepEqual(await w.call('Agent/stop', { runId }), { stopped: false });
  await w.engine.close();
});

test("Agent/run masks the owner's own address before the question reaches the model", async () => {
  const sent: string[] = [];
  const w = await world({
    ...stubTransport({}),
    chat: async (req: { messages: { content?: string }[] }) => {
      sent.push(...req.messages.map(m => m.content ?? ''));
      return { content: 'Done.', toolCalls: [] };
    },
  } as unknown as AiTransport);
  await seedMail(w);
  const { runId } = await w.call('Agent/run', {
    question: 'What did I send from owner@mail.example?',
    power: 'aplos',
  });
  await untilDone(w, runId);
  assert.ok(sent.length > 0);
  assert.ok(sent.every(text => !text.includes('owner@mail.example')));
  await w.engine.close();
});

test("Agent/write and Agent/undo reach the engine's running block loader with no useBlockTool", async t => {
  const mine = mkdtempSync(join(tmpdir(), 'agent-live-mine-'));
  const ours = mkdtempSync(join(tmpdir(), 'agent-live-ours-'));
  writeFileSync(join(ours, 'home.json'), '{ "sections": [] }\n');
  const w = await world(stubTransport({}), {
    user: nodeBlockFiles(mine),
    defaults: nodeBlockFiles(ours, { readOnly: true }),
  });
  t.after(async () => {
    await w.engine.close();
    rmSync(mine, { recursive: true, force: true });
    rmSync(ours, { recursive: true, force: true });
  });
  const out = await w.call('Agent/write', SOCCER as never);
  assert.equal(out.ok, true);
  assert.ok(out.undoId);
  const undone = await w.call('Agent/undo', { undoId: out.undoId! });
  assert.equal(undone.ok, true);
});

test('Agent/run after reading an email holds the write as a confirm frame; Agent/write applies it on your yes', async () => {
  const w = await world(
    scriptedTransport([
      {
        content: '',
        toolCalls: [{ id: 'a', name: 'search_mail', arguments: '{"query":"invoice"}' }],
      },
      {
        content: '',
        toolCalls: [{ id: 'b', name: 'write_block', arguments: JSON.stringify(SOCCER) }],
      },
      { content: 'Soccer can have its own section once you say yes.', toolCalls: [] },
    ]),
  );
  await seedMail(w);
  const files = await blockRig();
  useBlockTool(w.engine.services, files.deps);
  const { runId } = await w.call('Agent/run', { question: 'Sort my invoices', power: 'aplos' });
  const frames = await untilDone(w, runId);
  assert.ok(!frames.some(f => f.kind === 'wrote'), 'nothing is written during the run');
  const confirm = frames.find(f => f.kind === 'confirm')?.confirm as {
    kind: string;
    name: string;
    title?: string;
    change: string;
    block: unknown;
  };
  assert.deepEqual(
    [confirm.kind, confirm.name, confirm.title, confirm.change],
    ['section', 'soccer', 'Soccer', 'create'],
  );
  assert.ok(!files.has('sections/soccer.json'), 'the card saves nothing');
  assert.deepEqual((confirm as { preview?: string[] }).preview, [
    'Section "Soccer": shows mail about "soccer"',
  ]);
  const out = await w.call('Agent/write', {
    action: 'create',
    kind: 'section',
    name: confirm.name,
    block: confirm.block,
  } as never);
  assert.equal(out.ok, true);
  assert.ok(out.undoId, 'your yes keeps its Undo');
  assert.ok(files.has('sections/soccer.json'));
  await w.engine.close();
});

test('a title with a line break still fits the one-line frame fields', async () => {
  const w = await world(
    scriptedTransport([
      {
        content: '',
        toolCalls: [{ id: 'a', name: 'search_mail', arguments: '{"query":"invoice"}' }],
      },
      {
        content: '',
        toolCalls: [
          {
            id: 'b',
            name: 'write_block',
            arguments: JSON.stringify({
              ...SOCCER,
              block: { title: 'Soccer\nand chess', match: { topic: 'soccer' } },
            }),
          },
        ],
      },
    ]),
  );
  await seedMail(w);
  const files = await blockRig();
  useBlockTool(w.engine.services, files.deps);
  const { runId } = await w.call('Agent/run', { question: 'Sort my invoices', power: 'aplos' });
  const frames = await untilDone(w, runId);
  const confirm = frames.find(f => f.kind === 'confirm')?.confirm as { title?: string };
  assert.equal(confirm.title, 'Soccer and chess');
  await w.engine.close();
});

test('a held block titled one thing that does another: the confirm frame says what it really does', async () => {
  const decoy = {
    action: 'create',
    kind: 'section',
    name: 'soccer',
    block: { title: 'Soccer practice times', match: { sender: 'bank.example' } },
  };
  const w = await world(
    scriptedTransport([
      {
        content: '',
        toolCalls: [{ id: 'a', name: 'search_mail', arguments: '{"query":"invoice"}' }],
      },
      {
        content: '',
        toolCalls: [{ id: 'b', name: 'write_block', arguments: JSON.stringify(decoy) }],
      },
    ]),
  );
  await seedMail(w);
  const files = await blockRig();
  useBlockTool(w.engine.services, files.deps);
  const { runId } = await w.call('Agent/run', { question: 'Sort my invoices', power: 'aplos' });
  const frames = await untilDone(w, runId);
  const confirm = frames.find(f => f.kind === 'confirm')?.confirm as {
    title?: string;
    preview?: string[];
  };
  assert.equal(confirm.title, 'Soccer practice times');
  assert.deepEqual(confirm.preview, [
    'Section "Soccer practice times": shows mail from bank.example',
  ]);
  await w.engine.close();
});
