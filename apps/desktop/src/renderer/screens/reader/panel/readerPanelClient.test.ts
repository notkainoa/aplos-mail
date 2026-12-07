/**
 * The reader panel behind the panel host's real wall, over a real MessageChannel, with the host's fake core (the
 * engine's panel calls aren't on next yet): the keys from DESIGN.md §8 run here or are handed on, and nothing the
 * panel sends breaks the contract.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BRIEF_RECORD, FULL_RECORD, RECORDS } from './fixtures';
import { FAKE_THEME } from '../../../shell/panels/fake-core';
import { REFUSALS } from '../../../shell/panels/wall';
import { createReaderCore, wallOnPort } from './readerCore';
import { connectReaderPanel } from './readerPanelClient';
import type { ReaderState } from './readerPanelModel';

const open: (() => void)[] = [];
test.afterEach(() => open.splice(0).forEach(close => close()));

const tick = () => new Promise(resolve => setTimeout(resolve, 10));

async function until(ready: () => boolean) {
  for (let tries = 0; tries < 200 && !ready(); tries += 1) await tick();
}

async function boot(
  conversationId: string,
  refuse?: string,
  prepare?: (core: ReturnType<typeof createReaderCore>) => void,
) {
  const channel = new MessageChannel();
  const core = createReaderCore(RECORDS);
  if (refuse) core.refuse.set(conversationId, refuse);
  prepare?.(core);
  const host = wallOnPort(channel.port1, core);
  void host.wall.show(conversationId);
  const states: ReaderState[] = [];
  let id = 0;
  const panel = connectReaderPanel(channel.port2, {
    onState: state => states.push(state),
    newId: () => `op-${++id}`,
  });
  await until(() => panel.state().record !== null || panel.state().unreadable !== null);
  await tick();
  const close = () => {
    panel.destroy();
    host.close();
    channel.port1.close();
    channel.port2.close();
  };
  open.push(close);
  return { host, core, panel, states, opened: core.opened, handed: core.keysHanded, close };
}

test('hello, then the record; a brief does not open the email until O', async () => {
  const r = await boot('conv-brief');
  assert.equal(r.host.received[0].type, 'hello');
  assert.equal(r.host.received[1].type, 'readConversation');
  assert.equal(r.panel.state().record?.short, BRIEF_RECORD.short);
  assert.deepEqual(r.opened, []);
  r.panel.press('o');
  await tick();
  assert.deepEqual(r.opened, ['conv-brief']);
  r.panel.press('o');
  await tick();
  assert.deepEqual(r.handed, ['o'], 'O again is the core’s: earlier messages and quoted text');
  assert.deepEqual(r.host.dropped, []);
});

test('a full record opens in the core’s frame at once', async () => {
  const r = await boot(FULL_RECORD.conversationId);
  assert.deepEqual(r.opened, ['conv-full']);
});

test('→ and E are Done; ← and L are Later; # is Trash; U marks read', async () => {
  for (const [chord, op] of [
    ['ArrowRight', 'done'],
    ['e', 'done'],
    ['ArrowLeft', 'later'],
    ['l', 'later'],
    ['#', 'trash'],
    ['u', 'read'],
  ] as const) {
    const r = await boot('conv-brief');
    r.panel.press(chord);
    await tick();
    const proposal = r.host.received.find(m => m.type === 'propose');
    assert.equal(proposal?.type === 'propose' && proposal.action.op, op, chord);
  }
});

test('I shows why; ⌥↑ moves it up a section, the change showing before the core answers', async () => {
  const r = await boot('conv-brief');
  r.panel.press('i');
  assert.equal(r.panel.state().whyOpen, true);
  r.panel.press('alt+ArrowUp');
  assert.equal(r.panel.state().record?.section, 'needsYou');
  await tick();
  const proposal = r.host.received.at(-1);
  assert.deepEqual(proposal?.type === 'propose' && proposal.action, {
    op: 'correct',
    conversationId: 'conv-brief',
    section: 'needsYou',
    treatment: undefined,
  });
});

test('a refused correction comes back with Retry, and Retry resends the same change', async () => {
  const r = await boot('conv-brief', 'Couldn’t move it. Try again.');
  r.panel.press('alt+ArrowDown');
  await tick();
  assert.equal(r.panel.state().record?.section, 'updates');
  assert.equal(r.panel.state().refusal?.reason, 'Couldn’t move it. Try again.');
  r.panel.run('reader.retry');
  await tick();
  const ids = r.host.received
    .filter(m => m.type === 'propose')
    .map(m => m.type === 'propose' && m.id);
  assert.deepEqual(ids, ['op-1', 'op-1']);
  assert.equal(r.core.applied.length, 2, 'Retry asks the engine again with the same id');
});

test('the palette’s “Show as a line” arrives as a command and corrects the treatment', async () => {
  const r = await boot('conv-brief');
  r.host.wall.command('showAsLine');
  await tick();
  assert.equal(r.panel.state().record?.treatment, 'line');
});

test('keys the reader does not run go back to the core: J/K, ↑/↓, R, ⇧R, F, ⌘F, Space to reply', async () => {
  const r = await boot(FULL_RECORD.conversationId);
  for (const chord of [
    'j',
    'k',
    'ArrowDown',
    'ArrowUp',
    'r',
    'shift+r',
    'f',
    'meta+f',
    'Space',
    'c',
  ]) {
    r.panel.press(chord);
  }
  await tick();
  assert.deepEqual(r.handed, [
    'j',
    'k',
    'ArrowDown',
    'ArrowUp',
    'r',
    'shift+r',
    'f',
    'meta+f',
    'Space',
    'c',
  ]);
  assert.equal(r.host.received.filter(m => m.type === 'propose').length, 0);
});

test('the Reply button hands the core R; Tab stays in the panel and Return keeps its default', async () => {
  const r = await boot(FULL_RECORD.conversationId);
  assert.equal(r.panel.run('mail.reply'), true);
  assert.equal(r.panel.press('Tab'), false);
  assert.equal(r.panel.press('Enter'), false);
  assert.equal(r.panel.press('e'), true);
  await tick();
  assert.deepEqual(r.handed, ['r', 'Enter']);
});

test('a conversation gone before the panel reads it says so', async () => {
  const r = await boot('conv-brief', undefined, core => {
    const record = core.record.bind(core);
    let reads = 0;
    core.record = async id => {
      reads += 1;
      return reads === 1 ? record(id) : undefined;
    };
  });
  assert.equal(r.panel.state().unreadable, REFUSALS.outside);
});

test('a change the core pushes through the wall replaces the panel’s copy', async () => {
  const r = await boot('conv-brief');
  r.core.emit([
    { change: 'moved', record: { ...BRIEF_RECORD, section: 'needsYou' }, from: 'updates' },
  ]);
  await tick();
  assert.equal(r.panel.state().record?.section, 'needsYou');
});

test('J / K: a new show reads the next conversation in the same frame; the same one again reads nothing', async () => {
  const r = await boot('conv-brief');
  await r.host.wall.show(FULL_RECORD.conversationId);
  await until(() => r.panel.state().record?.conversationId === FULL_RECORD.conversationId);
  await r.host.wall.show(FULL_RECORD.conversationId);
  await tick();
  const reads = r.host.received.filter(m => m.type === 'readConversation');
  assert.deepEqual(
    reads.map(m => m.type === 'readConversation' && m.conversationId),
    ['conv-brief', 'conv-full'],
  );
  assert.deepEqual(r.host.dropped, []);
});

test('the panel drops a record outside its grant, and an answer to an older show', async () => {
  const channel = new MessageChannel();
  const sent: unknown[] = [];
  channel.port1.onmessage = event => sent.push(event.data);
  const panel = connectReaderPanel(channel.port2, { onState: () => undefined });
  open.push(() => {
    panel.destroy();
    channel.port1.close();
    channel.port2.close();
  });
  const post = (message: unknown) => channel.port1.postMessage(message);
  const grant = { mail: ['needsYou'], depth: 'record', irreversible: [] };
  const keys = { bindings: [] };
  post({ v: 1, type: 'init', grant, keys, theme: FAKE_THEME, density: 'comfortable' });
  post({ v: 1, type: 'show', conversationId: BRIEF_RECORD.conversationId });
  await until(() => sent.length >= 2);
  post({ v: 1, type: 'conversation', req: 'r1', record: BRIEF_RECORD });
  await tick();
  assert.equal(panel.state().record, null, 'a record in updates is outside a needsYou grant');
  post({ v: 1, type: 'show', conversationId: FULL_RECORD.conversationId });
  await until(() => sent.length >= 3);
  post({ v: 1, type: 'conversation', req: 'r1', record: { ...BRIEF_RECORD, section: 'needsYou' } });
  await tick();
  assert.equal(panel.state().record, null, 'the answer to the first show is stale');
  post({ v: 1, type: 'conversation', req: 'r2', record: { ...FULL_RECORD, section: 'needsYou' } });
  await until(() => panel.state().record !== null);
  assert.equal(panel.state().record?.conversationId, FULL_RECORD.conversationId);
});
