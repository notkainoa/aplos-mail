/**
 * The bridge runner and writer (S7c) on a fake client: `Agent/*` calls and `progress` frames, no engine, no key.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeRunner, bridgeWriter, PANELS_NOT_YET, type AgentClient } from './bridge';
import { createSidebarAgent } from './controller';
import { fakeCore } from './fakes';
import type { AgentPower, IrreversibleRequest } from './ports';

const power: AgentPower = { kind: 'aplos', provider: 'groq' };

const SEND: IrreversibleRequest = {
  action: { op: 'send', draftId: 'd1' },
  target: 'Reply to Jordan',
  detail: 'To jordan@school.example',
};

function fakeClient(frames: (runId: string) => object[]) {
  const listeners = new Set<(f: unknown) => void>();
  const calls: { method: string; args: unknown }[] = [];
  const emit = (f: object) =>
    listeners.forEach(l => l({ frame: 'progress', source: 'agent', ...f }));
  const agent = {
    run: async (args: unknown) => {
      calls.push({ method: 'run', args });
      const runId = 'agent-1';
      // Frames can arrive before the reply; the bridge keeps them.
      emit({ runId: 'agent-other', kind: 'text', delta: 'not mine' });
      for (const f of frames(runId)) emit({ runId, ...f });
      return { runId };
    },
    stop: async (args: unknown) => {
      calls.push({ method: 'stop', args });
      return { stopped: true };
    },
    write: async (args: unknown) => {
      calls.push({ method: 'write', args });
      return { ok: true, line: 'New section Soccer. Undo', undoId: 'undo-9' };
    },
    undo: async (args: unknown) => {
      calls.push({ method: 'undo', args });
      return { ok: false, reason: 'The file changed since, so it was not undone.' };
    },
  };
  const client = {
    subscribe: (l: (f: unknown) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    api: { agent },
  } as unknown as AgentClient;
  return { client, calls, emit };
}

test('a run through the bridge shows steps, the answer and the engine write with its Undo', async () => {
  const { client, calls } = fakeClient(() => [
    { kind: 'step', step: { id: 's', text: 'Searching your mail', state: 'done' } },
    {
      kind: 'wrote',
      wrote: {
        line: 'New section Soccer. Undo',
        undoId: 'undo-1',
        kind: 'section',
        name: 'soccer',
        title: 'Soccer',
        change: 'create',
      },
    },
    { kind: 'text', delta: 'Soccer has its own section.' },
    { kind: 'done' },
  ]);
  const agent = createSidebarAgent({
    runner: bridgeRunner(client),
    writer: bridgeWriter(client),
    core: fakeCore(),
    power,
  });
  await agent.ask('Put soccer mail in its own section');
  assert.deepEqual(calls[0], {
    method: 'run',
    args: { question: 'Put soccer mail in its own section', power: 'aplos' },
  });
  const turn = agent.get().turns.at(-1)!;
  assert.equal(turn.state, 'answered');
  const json = JSON.stringify(turn);
  assert.match(json, /Searching your mail/);
  assert.match(json, /Soccer has its own section/);
  assert.doesNotMatch(json, /not mine/, "another run's frames stay out");
  const [write] = turn.writes;
  assert.equal(write?.undoId, 'undo-1', 'the write line shows with its Undo');
  assert.equal(write?.write.title, 'Soccer');
  await agent.undo(write!.id);
  assert.deepEqual(calls.at(-1), { method: 'undo', args: { undoId: 'undo-1' } });
});

test('a request from the engine becomes a grant card, and an error frame is its plain reason', async () => {
  const { client } = fakeClient(() => [
    { kind: 'request', request: SEND },
    {
      kind: 'error',
      problem: { reasonCode: 'ai.failed', message: 'Add your Groq key in Settings → AI.' },
    },
    { kind: 'done' },
  ]);
  const agent = createSidebarAgent({
    runner: bridgeRunner(client),
    writer: bridgeWriter(client),
    core: fakeCore(),
    power,
  });
  await agent.ask('Send it');
  const json = JSON.stringify(agent.get());
  assert.match(json, /Reply to Jordan/);
  assert.match(json, /Add your Groq key in Settings → AI\./);
});

test('Stop calls Agent/stop with the run id and ends the turn', async () => {
  const { client, calls, emit } = fakeClient(() => [
    { kind: 'step', step: { id: 's', text: 'Thinking', state: 'running' } },
  ]);
  const agent = createSidebarAgent({
    runner: bridgeRunner(client),
    writer: bridgeWriter(client),
    core: fakeCore(),
    power,
  });
  const asked = agent.ask('Long one');
  await new Promise(r => setTimeout(r, 5));
  agent.stop();
  emit({ runId: 'agent-1', kind: 'text', delta: 'too late' });
  await asked;
  assert.deepEqual(calls.at(-1), { method: 'stop', args: { runId: 'agent-1' } });
  assert.equal(agent.get().turns.at(-1)!.state, 'stopped');
  assert.doesNotMatch(JSON.stringify(agent.get()), /too late/);
});

test('the writer maps a Retry onto Agent/write, and panels are refused plainly', async () => {
  const { client, calls } = fakeClient(() => []);
  const writer = bridgeWriter(client);
  const out = await writer.write({
    kind: 'section',
    name: 'soccer',
    change: 'update',
    body: { title: 'Soccer' },
  });
  assert.deepEqual(out, { ok: true, undoId: 'undo-9' });
  assert.deepEqual(calls[0], {
    method: 'write',
    args: { action: 'edit', kind: 'section', name: 'soccer', block: { title: 'Soccer' } },
  });
  const undone = await writer.undo('undo-9');
  assert.deepEqual(undone, { ok: false, reason: 'The file changed since, so it was not undone.' });
  const panel = await writer.write({ kind: 'panel', name: 'p', change: 'create' } as never);
  assert.deepEqual(panel, { ok: false, reason: PANELS_NOT_YET });
});

test('a confirm frame shows a settings card; your yes sends the block through Agent/write', async () => {
  const { client, calls } = fakeClient(() => [
    {
      kind: 'confirm',
      confirm: {
        kind: 'section',
        name: 'soccer',
        title: 'Soccer',
        change: 'create',
        block: { title: 'Soccer', match: { topic: 'soccer' } },
      },
    },
    { kind: 'done' },
  ]);
  const agent = createSidebarAgent({
    runner: bridgeRunner(client),
    writer: bridgeWriter(client),
    core: fakeCore(),
    power,
  });
  await agent.ask('Sort the league mail');
  const card = agent.get().turns[0]!.grants[0]!;
  assert.equal(card.request.kind, 'write');
  assert.equal(card.state, 'pending');
  assert.ok(!calls.some(c => c.method === 'write'), 'nothing is written before your yes');
  agent.decide(card.id, true);
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(calls.find(c => c.method === 'write')?.args, {
    action: 'create',
    kind: 'section',
    name: 'soccer',
    block: { title: 'Soccer', match: { topic: 'soccer' } },
  });
  assert.equal(agent.get().turns[0]!.writes[0]?.undoId, 'undo-9');
});

test('two confirm frames open one card at a time, each with its own yes', async () => {
  const held = (name: string) => ({
    kind: 'confirm',
    confirm: {
      kind: 'section',
      name,
      change: 'create',
      preview: [`Shows mail about ${name}`],
      block: {},
    },
  });
  const { client, calls } = fakeClient(() => [held('soccer'), held('chess'), { kind: 'done' }]);
  const agent = createSidebarAgent({
    runner: bridgeRunner(client),
    writer: bridgeWriter(client),
    core: fakeCore(),
    power,
  });
  await agent.ask('Sort the club mail');
  const grants = () => agent.get().turns[0]!.grants;
  assert.equal(grants().length, 1, 'the second card waits for the first');
  const first = grants()[0]!.request;
  assert.deepEqual(first.kind === 'write' && first.preview, ['Shows mail about soccer']);
  agent.decide(grants()[0]!.id, true);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(grants().length, 2);
  assert.equal(grants()[1]!.state, 'pending');
  agent.decide(grants()[1]!.id, false);
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(
    calls.filter(c => c.method === 'write').map(c => (c.args as { name: string }).name),
    ['soccer'],
  );
});

test('Stop with a card queued behind the open one answers both no: nothing from the stopped run is written', async () => {
  const held = (name: string) => ({
    kind: 'confirm',
    confirm: { kind: 'section', name, change: 'create', block: {} },
  });
  const { client, calls } = fakeClient(() => [held('soccer'), held('chess')]);
  const agent = createSidebarAgent({
    runner: bridgeRunner(client),
    writer: bridgeWriter(client),
    core: fakeCore(),
    power,
  });
  const asked = agent.ask('Sort the club mail');
  await new Promise(r => setTimeout(r, 0));
  assert.equal(agent.get().turns[0]!.grants.length, 1, 'the run is still going, one card open');
  agent.stop();
  await asked;
  await new Promise(r => setTimeout(r, 0));
  const grants = agent.get().turns[0]!.grants;
  assert.ok(
    grants.every(g => g.state !== 'pending'),
    'no card from the stopped run waits for Apply',
  );
  assert.ok(!calls.some(c => c.method === 'write'));
});
