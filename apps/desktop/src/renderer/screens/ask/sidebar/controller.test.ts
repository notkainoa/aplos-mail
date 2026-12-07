/**
 * The sidebar agent's promises: a write shows its plain line at once and Undo takes it back; a refused write says
 * why and Retry tries again; send, forward and delete forever never reach the core without your yes, and stopping
 * answers no; the built-in agent cannot write a panel; Esc and Return act on the open card first.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptPending, escape } from './commands';
import { createSidebarAgent } from './controller';
import { fakeBlockWriter, fakeCore, scriptedAgent, type Script } from './fakes';
import { writeText } from './SidebarAgent';
import type { AgentPower, BlockWrite, IrreversibleRequest } from './ports';
import { pendingGrant } from './sidebar.model';

const CLAUDE: AgentPower = { kind: 'claudeCode' };
const APLOS: AgentPower = { kind: 'aplos', provider: 'Groq' };
const SOCCER: BlockWrite = {
  kind: 'section',
  name: 'soccer',
  title: 'Soccer',
  change: 'create',
  body: { match: { from: ['coach@league.example'] } },
};
const SHIPPING: BlockWrite = {
  kind: 'treatment',
  name: 'shipping',
  title: 'Shipping',
  change: 'update',
  body: { match: { topic: 'shipping' }, treatment: 'line' },
};
const SEND: IrreversibleRequest = {
  action: { op: 'send', draftId: 'draft-1' },
  target: 'Reply to Jordan Park',
  detail: 'To jordan@school.example',
};

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function until(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i += 1) await tick();
  assert.ok(check(), 'condition never held');
}

function setup(script: Script, power: AgentPower | null = CLAUDE) {
  const writer = fakeBlockWriter();
  const core = fakeCore();
  const agent = createSidebarAgent({ runner: scriptedAgent(script), writer, core, power });
  return { writer, core, agent };
}

function lines(agent: ReturnType<typeof setup>['agent']) {
  return agent.get().turns.flatMap(turn => turn.writes.map(writeText));
}

test('a write shows "New section Soccer." and Undo takes it back', async () => {
  const { writer, agent } = setup(async function* (_input, tools) {
    yield { type: 'step', text: 'Reading your sections' };
    await tools.writeBlock(SOCCER);
    yield { type: 'text', text: 'Soccer mail now has its own section.' };
  });
  await agent.ask('Make a section for soccer');
  assert.deepEqual(lines(agent), ['New section Soccer.']);
  assert.ok(writer.files.has('section/soccer'));
  assert.equal(agent.get().turns[0]?.state, 'answered');
  await agent.undoNewest();
  assert.deepEqual(lines(agent), ['Undone: new section Soccer.']);
  assert.equal(writer.files.has('section/soccer'), false);
});

test('the line shows before the engine answers', async () => {
  let release: () => void = () => undefined;
  const { writer, agent } = setup(async function* (_input, tools) {
    await tools.writeBlock(SOCCER);
    yield { type: 'text', text: 'Done.' };
  });
  const slow = writer.write;
  writer.write = write =>
    new Promise(resolve => {
      release = () => void slow(write).then(resolve);
    });
  const run = agent.ask('Make a section for soccer');
  await until(() => lines(agent).length === 1);
  assert.deepEqual(lines(agent), ['New section Soccer.']);
  release();
  await run;
  assert.ok(agent.get().turns[0]?.writes[0]?.undoId);
});

test('a refused write says why, and Retry writes it', async () => {
  const { writer, agent } = setup(async function* (_input, tools) {
    await tools.writeBlock(SOCCER);
    yield { type: 'text', text: 'Tried.' };
  });
  writer.refuseNext('The folder is busy');
  await agent.ask('Make a section for soccer');
  assert.deepEqual(lines(agent), ["Couldn't add section Soccer. The folder is busy."]);
  const id = agent.get().turns[0]!.writes[0]!.id;
  await agent.retryWrite(id);
  assert.deepEqual(lines(agent), ['New section Soccer.']);
});

test('send waits for your yes, and Return gives it', async () => {
  const { core, agent } = setup(async function* (_input, tools) {
    const outcome = await tools.requestAction(SEND);
    yield { type: 'text', text: outcome.ok ? 'Sent.' : 'Left it.' };
  });
  const run = agent.ask('Send my reply to Jordan');
  await until(() => pendingGrant(agent.get()) !== undefined);
  assert.equal(core.performed.length, 0);
  acceptPending(agent);
  await run;
  assert.deepEqual(core.performed, [SEND.action]);
  assert.equal(agent.get().turns[0]?.grants[0]?.state, 'granted');
});

test('Esc on a card says not now: nothing is sent', async () => {
  const { core, agent } = setup(async function* (_input, tools) {
    await tools.requestAction({
      action: { op: 'deleteForever', conversationId: 'c-1' },
      target: 'Old invoices',
      detail: '12 emails',
    });
    yield { type: 'text', text: 'Kept them.' };
  });
  let closed = false;
  const run = agent.ask('Delete the old invoices forever');
  await until(() => pendingGrant(agent.get()) !== undefined);
  escape(agent, () => {
    closed = true;
  });
  await run;
  assert.equal(core.performed.length, 0);
  assert.equal(closed, false);
  assert.equal(agent.get().turns[0]?.grants[0]?.state, 'declined');
});

test('stopping the turn answers an open forward with no', async () => {
  const { core, agent } = setup(async function* (_input, tools) {
    await tools.requestAction({
      action: { op: 'forward', conversationId: 'c-2', to: [{ address: 'sam@family.example' }] },
      target: 'Field trip form',
      detail: 'To sam@family.example',
    });
    yield { type: 'text', text: 'Forwarded.' };
  });
  const run = agent.ask('Forward the field trip form to Sam');
  await until(() => pendingGrant(agent.get()) !== undefined);
  agent.stop();
  await run;
  assert.equal(core.performed.length, 0);
  assert.equal(agent.get().turns[0]?.state, 'stopped');
  assert.equal(agent.get().turns[0]?.grants[0]?.state, 'declined');
});

test('a refusal after your yes shows Retry, and Retry performs it', async () => {
  const { core, agent } = setup(async function* (_input, tools) {
    await tools.requestAction(SEND);
    yield { type: 'text', text: 'Done.' };
  });
  core.refuseNext('You are offline');
  const run = agent.ask('Send my reply');
  await until(() => pendingGrant(agent.get()) !== undefined);
  acceptPending(agent);
  await run;
  const card = agent.get().turns[0]!.grants[0]!;
  assert.equal(card.state, 'refused');
  await agent.retryGrant(card.id);
  assert.deepEqual(core.performed, [SEND.action]);
});

test('the built-in agent cannot write a panel; Claude Code asks for the access first', async () => {
  const panel: BlockWrite = {
    kind: 'panel',
    name: 'soccerBoard',
    title: 'Soccer board',
    change: 'create',
    manifest: {
      name: 'soccerBoard',
      title: 'Soccer board',
      mail: ['soccer'],
      depth: 'record',
      commands: [],
      irreversible: [],
    },
    asked: { mail: ['soccer'], depth: 'record', irreversible: [] },
  };
  const script: Script = async function* (_input, tools) {
    await tools.writeBlock(panel);
    yield { type: 'text', text: 'Done.' };
  };
  const built = setup(script, APLOS);
  await built.agent.ask('Make a soccer board');
  assert.deepEqual(lines(built.agent), [
    "Couldn't add panel Soccer board. Panels need your Claude Code or Codex.",
  ]);
  assert.equal(built.writer.files.size, 0);

  const coding = setup(script, CLAUDE);
  const run = coding.agent.ask('Make a soccer board');
  await until(() => pendingGrant(coding.agent.get()) !== undefined);
  assert.equal(coding.writer.files.size, 0);
  acceptPending(coding.agent);
  await run;
  assert.deepEqual(lines(coding.agent), ['New panel Soccer board.']);
});

test('with no agent set up, asking does nothing', async () => {
  const { agent } = setup(async function* () {
    yield { type: 'text', text: 'never' };
  }, null);
  await agent.ask('Hello');
  assert.equal(agent.get().turns.length, 0);
});

test('Esc stops, then clears the field, then closes', async () => {
  const { agent } = setup(async function* () {
    yield { type: 'text', text: 'Done.' };
  });
  let closed = 0;
  agent.setField('draft question');
  escape(agent, () => {
    closed += 1;
  });
  assert.equal(agent.get().field, '');
  escape(agent, () => {
    closed += 1;
  });
  assert.equal(closed, 1);
});

test('a write held after reading mail waits for your yes; yes writes it with Undo, no writes nothing', async () => {
  const { writer, agent } = setup(async function* (_input, tools) {
    const first = await tools.confirmWrite(SOCCER);
    yield { type: 'text', text: first.ok ? 'Added.' : 'Left it.' };
    const second = await tools.confirmWrite(SHIPPING);
    yield { type: 'text', text: second.ok ? 'Changed.' : 'Left it.' };
  });
  const run = agent.ask('Sort the league mail');
  await until(() => pendingGrant(agent.get()) !== undefined);
  assert.equal(writer.files.size, 0, 'nothing is written before your yes');
  acceptPending(agent);
  await until(() => agent.get().turns[0]?.grants.length === 2);
  escape(agent, () => undefined);
  await run;
  const turn = agent.get().turns[0]!;
  assert.deepEqual(
    turn.grants.map(g => [g.request.kind, g.state]),
    [
      ['write', 'granted'],
      ['write', 'declined'],
    ],
  );
  assert.deepEqual(lines(agent), ['New section Soccer.']);
  assert.ok(writer.files.has('section/soccer'));
  assert.equal(writer.files.has('treatment/shipping'), false);
  await agent.undoNewest();
  assert.equal(writer.files.has('section/soccer'), false);
});

test('stopping the turn answers an open settings card with no', async () => {
  let outcome: unknown;
  const { writer, agent } = setup(async function* (_input, tools) {
    outcome = await tools.confirmWrite(SOCCER);
    yield { type: 'text', text: 'Left it.' };
  });
  const run = agent.ask('Sort the league mail');
  await until(() => pendingGrant(agent.get()) !== undefined);
  agent.stop();
  await run;
  assert.deepEqual(outcome, { ok: false, reason: 'stopped' });
  assert.equal(writer.files.size, 0);
});
