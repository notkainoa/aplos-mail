/**
 * The wall against a fake core (the engine's panel calls are not on next yet): grants are enforced, refusals reach
 * the panel, bad messages are dropped, and Esc / ⌘K go to the core and never to the panel.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import type { CoreToPanel, PanelGrant } from '@aplos/contract/panels/protocol';
import { createFakeCore, fakeRecord } from './fake-core';
import { panelUrl } from './frame';
import { grantFor } from './grant';
import { chordKeyInit, coreChord, routePanelKey } from './keys';
import {
  createPanelWall,
  MAX_CONFIRMED_PROPOSALS,
  MAX_PENDING_PROPOSALS,
  REFUSALS,
  type DropReason,
} from './wall';

const manifest = PanelManifest.parse({
  name: 'triage',
  title: 'Triage',
  mail: ['home', 'updates'],
  depth: 'record',
  commands: [{ id: 'snooze', label: 'Snooze' }],
  irreversible: [],
});

const RECORDS = [fakeRecord('c1', 'home'), fakeRecord('c2', 'updates'), fakeRecord('c3', 'money')];

function setup(grant: PanelGrant = grantFor(manifest)!) {
  const core = createFakeCore(RECORDS);
  const posted: CoreToPanel[] = [];
  const drops: DropReason[] = [];
  const wall = createPanelWall({
    manifest,
    grant,
    core,
    post: message => posted.push(message),
    onDrop: reason => drops.push(reason),
  });
  const send = (message: unknown) => wall.receive(message);
  const last = () => posted.at(-1);
  return { core, posted, drops, wall, send, last };
}

async function greeted(grant?: PanelGrant) {
  const ctx = setup(grant);
  await ctx.send({ v: 1, type: 'hello', panel: 'triage' });
  return ctx;
}

test('hello gets init with the grant, keys, theme and density', async () => {
  const { posted } = await greeted();
  assert.equal(posted.length, 1);
  const init = posted[0];
  assert.equal(init.type, 'init');
  if (init.type !== 'init') return;
  assert.deepEqual(init.grant, { mail: ['home', 'updates'], depth: 'record', irreversible: [] });
  assert.equal(init.density, 'comfortable');
});

test('grant: the owner can narrow the manifest, never widen it', () => {
  const wide = PanelManifest.parse({
    ...manifest,
    mail: 'all',
    depth: 'fullText',
    irreversible: ['send'],
  });
  assert.deepEqual(grantFor(manifest, { mail: 'all', depth: 'fullText', irreversible: ['send'] }), {
    mail: ['home', 'updates'],
    depth: 'record',
    irreversible: [],
  });
  assert.deepEqual(grantFor(wide, { mail: ['home'], depth: 'record', irreversible: [] }), {
    mail: ['home'],
    depth: 'record',
    irreversible: [],
  });
  assert.equal(grantFor(manifest, { mail: ['money'] }), undefined);
});

test('grant: a section outside it is refused, one inside is answered', async () => {
  const { send, last } = await greeted();
  await send({ v: 1, type: 'readSection', req: 'r1', section: 'money', limit: 50 });
  assert.deepEqual(last(), { v: 1, type: 'readRefused', req: 'r1', reason: REFUSALS.section });
  await send({ v: 1, type: 'readSection', req: 'r2', section: 'home', limit: 50 });
  const answer = last();
  assert.equal(answer?.type, 'section');
  if (answer?.type !== 'section') return;
  assert.deepEqual(
    answer.records.map(record => record.conversationId),
    ['c1'],
  );
});

test('grant: a conversation outside it is refused like a missing one, and never opened', async () => {
  const { send, last, core } = await greeted();
  await send({ v: 1, type: 'readConversation', req: 'r1', conversationId: 'c3' });
  assert.deepEqual(last(), { v: 1, type: 'readRefused', req: 'r1', reason: REFUSALS.outside });
  await send({ v: 1, type: 'readConversation', req: 'r2', conversationId: 'nope' });
  assert.deepEqual(last(), { v: 1, type: 'readRefused', req: 'r2', reason: REFUSALS.outside });
  await send({ v: 1, type: 'open', conversationId: 'c3' });
  await send({ v: 1, type: 'open', conversationId: 'c1' });
  assert.deepEqual(core.opened, ['c1']);
});

test('grant: forwarded key context strips conversations outside the panel grant', async () => {
  const received: {
    chord: string;
    context?: { conversationId?: string; selectedIds?: readonly string[] };
  }[] = [];
  const { send, core } = await greeted();
  core.key = (chord, context) => void received.push({ chord, context });
  await send({ v: 1, type: 'key', chord: 'r', conversationId: 'c3' });
  await send({ v: 1, type: 'key', chord: 'r', conversationId: 'c1' });
  await send({
    v: 1,
    type: 'key',
    chord: '#',
    conversationId: 'c1',
    selectedIds: ['c1', 'c3', 'c2', 'c1'],
  });
  assert.deepEqual(received, [
    { chord: 'r', context: {} },
    { chord: 'r', context: { conversationId: 'c1' } },
    { chord: '#', context: { conversationId: 'c1', selectedIds: ['c1', 'c2'] } },
  ]);
});

test('show: one before hello waits for init, and one outside the grant never crosses', async () => {
  const { send, posted, wall } = setup();
  await wall.show('c1');
  assert.equal(posted.length, 0);
  await send({ v: 1, type: 'hello', panel: 'triage' });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(posted.at(-1), { v: 1, type: 'show', conversationId: 'c1' });
  await wall.show('c3');
  await wall.show('nope');
  assert.equal(posted.length, 2);
  await wall.show('c2');
  assert.deepEqual(posted.at(-1), { v: 1, type: 'show', conversationId: 'c2' });
});

test('grant: record-only gets no text; full text gets it inside the grant only', async () => {
  const recordOnly = await greeted();
  await recordOnly.send({ v: 1, type: 'readText', req: 'r1', conversationId: 'c1' });
  assert.deepEqual(recordOnly.last(), {
    v: 1,
    type: 'readRefused',
    req: 'r1',
    reason: REFUSALS.depth,
  });
  const full = await greeted({ mail: ['home'], depth: 'fullText', irreversible: [] });
  await full.send({ v: 1, type: 'readText', req: 'r2', conversationId: 'c1' });
  assert.equal(full.last()?.type, 'text');
  await full.send({ v: 1, type: 'readText', req: 'r3', conversationId: 'c2' });
  assert.deepEqual(full.last(), { v: 1, type: 'readRefused', req: 'r3', reason: REFUSALS.outside });
});

test('grant: a record never carries fields the contract leaves out (no body crosses)', async () => {
  const core = createFakeCore([{ ...fakeRecord('c1', 'home'), body: '<p>secret</p>' } as never]);
  const posted: CoreToPanel[] = [];
  const wall = createPanelWall({
    manifest,
    grant: grantFor(manifest)!,
    core,
    post: m => posted.push(m),
  });
  await wall.receive({ v: 1, type: 'hello', panel: 'triage' });
  await wall.receive({ v: 1, type: 'readConversation', req: 'r1', conversationId: 'c1' });
  assert.equal(JSON.stringify(posted).includes('secret'), false);
});

test('grant: changes are pushed filtered, and a move across the edge becomes add or remove', async () => {
  const { core, posted } = await greeted();
  core.emit([
    { change: 'added', record: fakeRecord('c4', 'home') },
    { change: 'added', record: fakeRecord('c5', 'money') },
    { change: 'moved', record: fakeRecord('c1', 'money'), from: 'home' },
    { change: 'moved', record: fakeRecord('c3', 'updates'), from: 'money' },
    { change: 'removed', conversationId: 'c6', section: 'money' },
  ]);
  assert.deepEqual(posted.at(-1), {
    v: 1,
    type: 'changed',
    changes: [
      { change: 'added', record: fakeRecord('c4', 'home') },
      { change: 'removed', conversationId: 'c1', section: 'home' },
      { change: 'added', record: fakeRecord('c3', 'updates') },
    ],
  });
  const before = posted.length;
  core.emit([{ change: 'added', record: fakeRecord('c7', 'money') }]);
  assert.equal(posted.length, before, 'nothing the panel may not see, not even an empty batch');
});

test('refusal: the engine refuses, and the panel hears why', async () => {
  const { send, last, core } = await greeted();
  core.refuse.set('c1', 'The server said no. Try again.');
  await send({ v: 1, type: 'propose', id: 'op-1', action: { op: 'done', conversationId: 'c1' } });
  assert.deepEqual(last(), {
    v: 1,
    type: 'refused',
    id: 'op-1',
    reason: 'The server said no. Try again.',
  });
  await send({ v: 1, type: 'propose', id: 'op-2', action: { op: 'done', conversationId: 'c2' } });
  assert.deepEqual(last(), { v: 1, type: 'confirmed', id: 'op-2' });
});

test('refusal: Retry with the refused id asks the engine again; a confirmed id is never applied twice', async () => {
  const { send, last, core } = await greeted();
  core.refuse.set('c1', 'The server said no. Try again.');
  const done = { v: 1, type: 'propose', id: 'op-1', action: { op: 'done', conversationId: 'c1' } };
  await send(done);
  assert.equal(last()?.type, 'refused');
  await send(done);
  assert.deepEqual(last(), { v: 1, type: 'confirmed', id: 'op-1' });
  await send(done);
  assert.deepEqual(last(), { v: 1, type: 'confirmed', id: 'op-1' });
  assert.equal(core.applied.length, 2);
});

test('sections: the home order reaches the panel in init and when it changes, granted sections only', async () => {
  const ctx = setup();
  let tell: (order: readonly string[]) => void = () => {};
  ctx.core.sections = () => ['updates', 'money', 'home'];
  ctx.core.onSections = listener => {
    tell = listener;
    return () => {};
  };
  await ctx.send({ v: 1, type: 'hello', panel: 'triage' });
  const init = ctx.posted[0];
  assert.deepEqual(init?.type === 'init' && init.sections, ['updates', 'home']);
  tell(['home', 'money', 'updates']);
  assert.deepEqual(ctx.last(), { v: 1, type: 'sections', sections: ['home', 'updates'] });
});

test('sections: a core that does not know the order leaves it out of init', async () => {
  const { posted } = await greeted();
  assert.equal(posted[0]?.type === 'init' && 'sections' in posted[0], false);
});

test('refusal: outside the grant or irreversible without it never reaches the engine', async () => {
  const { send, last, core } = await greeted();
  await send({ v: 1, type: 'propose', id: 'op-1', action: { op: 'trash', conversationId: 'c3' } });
  assert.deepEqual(last(), { v: 1, type: 'refused', id: 'op-1', reason: REFUSALS.outside });
  await send({
    v: 1,
    type: 'propose',
    id: 'op-2',
    action: { op: 'deleteForever', conversationId: 'c1' },
  });
  assert.deepEqual(last(), { v: 1, type: 'refused', id: 'op-2', reason: REFUSALS.irreversible });
  await send({ v: 1, type: 'propose', id: 'op-3', action: { op: 'send', draftId: 'd1' } });
  assert.deepEqual(last(), { v: 1, type: 'refused', id: 'op-3', reason: REFUSALS.irreversible });
  assert.deepEqual(core.applied, []);
});

test('refusal: an engine failure is a refusal, and a replayed id is never applied twice', async () => {
  const { send, last, core, posted } = await greeted();
  core.apply = async () => {
    throw new Error('boom');
  };
  await send({ v: 1, type: 'propose', id: 'op-1', action: { op: 'done', conversationId: 'c1' } });
  assert.deepEqual(last(), { v: 1, type: 'refused', id: 'op-1', reason: REFUSALS.failed });
  let calls = 0;
  core.apply = async () => {
    calls += 1;
    return { ok: true };
  };
  await send({ v: 1, type: 'propose', id: 'op-2', action: { op: 'done', conversationId: 'c1' } });
  await send({ v: 1, type: 'propose', id: 'op-2', action: { op: 'done', conversationId: 'c1' } });
  assert.equal(calls, 1);
  assert.deepEqual(posted.slice(-2), [
    { v: 1, type: 'confirmed', id: 'op-2' },
    { v: 1, type: 'confirmed', id: 'op-2' },
  ]);
});

test('refusal: a refused id is judged again on Retry, so an irreversible change asks again', async () => {
  const { send, last, core } = await greeted({
    mail: ['home', 'updates'],
    depth: 'record',
    irreversible: ['send'],
  });
  core.drafts.set('d1', { owned: true, conversationId: 'c1' });
  let answers = 0;
  core.apply = async () => {
    answers += 1;
    return answers === 1 ? { ok: false, reason: 'You said no.' } : { ok: true };
  };
  const propose = { v: 1, type: 'propose', id: 'op-1', action: { op: 'send', draftId: 'd1' } };
  await send(propose);
  assert.deepEqual(last(), { v: 1, type: 'refused', id: 'op-1', reason: 'You said no.' });
  await send(propose);
  assert.deepEqual(last(), { v: 1, type: 'confirmed', id: 'op-1' });
  await send(propose);
  assert.equal(answers, 2, 'a confirmed id is never applied again');
});

test('bad messages are dropped without an answer', async () => {
  const { send, posted, drops, core } = await greeted();
  const bad: unknown[] = [
    null,
    'hello',
    42,
    { type: 'readKeys', req: 'r1' },
    { v: 2, type: 'readKeys', req: 'r1' },
    { v: 1, type: 'readEverything', req: 'r1' },
    { v: 1, type: 'readSection', req: 'r1', section: 'home', limit: 0 },
    { v: 1, type: 'readSection', req: 'r1', section: 'Home Page', limit: 5 },
    { v: 1, type: 'readSection', req: 'r\n1', section: 'home', limit: 5 },
    { v: 1, type: 'propose', id: 'op-1', action: { op: 'archiveAll' } },
    { v: 1, type: 'propose', id: 'op-1', action: { op: 'forward', conversationId: 'c1', to: [] } },
    { v: 1, type: 'open', conversationId: '' },
    { v: 1, type: 'key', chord: 'x'.repeat(41) },
    { v: 1, type: 'readText', req: 'r'.repeat(101), conversationId: 'c1' },
  ];
  const before = posted.length;
  for (const message of bad) await send(message);
  assert.equal(posted.length, before);
  assert.deepEqual(
    drops,
    bad.map(() => 'invalid'),
  );
  assert.deepEqual(core.applied, []);
  assert.deepEqual(core.opened, []);
  assert.deepEqual(core.keysHanded, []);
});

test('bad messages: nothing before hello, and a hello for another panel is dropped', async () => {
  const { send, posted, drops } = setup();
  await send({ v: 1, type: 'readKeys', req: 'r1' });
  await send({ v: 1, type: 'hello', panel: 'other' });
  assert.deepEqual(posted, []);
  assert.deepEqual(drops, ['beforeHello', 'wrongPanel']);
  await send({ v: 1, type: 'hello', panel: 'triage' });
  await send({ v: 1, type: 'hello', panel: 'triage' });
  assert.equal((posted as CoreToPanel[]).filter(message => message.type === 'init').length, 1);
});

test('bad messages: a closed wall answers nothing', async () => {
  const { send, posted, wall, core } = await greeted();
  wall.close();
  await send({ v: 1, type: 'readKeys', req: 'r1' });
  core.emit([{ change: 'added', record: fakeRecord('c4', 'home') }]);
  assert.equal(posted.length, 1);
});

test('commands: manifest commands and key-bound commands reach the panel; undeclared ones are blocked', async () => {
  const { wall, last, posted } = await greeted();
  wall.command('snooze');
  assert.deepEqual(last(), { v: 1, type: 'command', command: 'snooze' });
  wall.command('done');
  assert.deepEqual(last(), { v: 1, type: 'command', command: 'done' });
  const before = posted.length;
  wall.command('deleteEverything');
  assert.equal(posted.length, before);
});

test('keys: Esc and ⌘K (and Ctrl+K) go to the core and never to the panel', () => {
  const order: string[] = [];
  const route = {
    core: (chord: string) => order.push(`core:${chord}`),
    panel: () => order.push('panel'),
  };
  const taken = [
    routePanelKey({ key: 'Escape' }, route),
    routePanelKey({ key: 'k', meta: true }, route),
    routePanelKey({ key: 'K', control: true }, route),
    routePanelKey({ key: 'Escape', shift: true }, route),
  ];
  assert.deepEqual(taken, [true, true, true, true]);
  assert.deepEqual(order, ['core:escape', 'core:meta+k', 'core:ctrl+k', 'core:escape']);
});

test('keys: every other key goes on to the panel first', () => {
  const order: string[] = [];
  const route = {
    core: (chord: string) => order.push(`core:${chord}`),
    panel: () => order.push('panel'),
  };
  for (const input of [
    { key: 'j' },
    { key: 'k' },
    { key: 'e' },
    { key: 'k', alt: true, meta: true },
  ])
    assert.equal(routePanelKey(input, route), false);
  assert.deepEqual(order, ['panel', 'panel', 'panel', 'panel']);
});

test('keys: a relayed chord replays as the same keydown the shell hears when typed', () => {
  for (const chord of ['escape', 'meta+k', 'ctrl+k'] as const) {
    const init = chordKeyInit(chord);
    assert.equal(coreChord({ key: init.key!, meta: init.metaKey, control: init.ctrlKey }), chord);
  }
});

test('frame: own origin per panel', () => {
  assert.equal(panelUrl('triage'), 'aplos-panel://triage/index.html');
  assert.equal(panelUrl('../etc'), undefined);
  assert.equal(panelUrl('Triage Page'), undefined);
});

test('propose tracking refuses overflow without evicting pending or confirmed proposal ids', async () => {
  // 1. Concurrent pending cap refuses overflow and keeps in-flight id collision detection intact.
  const resolvers: (() => void)[] = [];
  const pendingCtx = await greeted();
  pendingCtx.core.apply = () =>
    new Promise(resolve => {
      resolvers.push(() => resolve({ ok: true }));
    });
  const inFlight: Promise<void>[] = [];
  for (let i = 0; i < MAX_PENDING_PROPOSALS; i++) {
    inFlight.push(
      pendingCtx.send({
        v: 1,
        type: 'propose',
        id: `p-${i}`,
        action: { op: 'done', conversationId: 'c1' },
      }),
    );
  }
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(resolvers.length, MAX_PENDING_PROPOSALS);

  await pendingCtx.send({
    v: 1,
    type: 'propose',
    id: 'p-overflow',
    action: { op: 'done', conversationId: 'c1' },
  });
  assert.deepEqual(pendingCtx.last(), {
    v: 1,
    type: 'refused',
    id: 'p-overflow',
    reason: REFUSALS.failed,
  });

  await pendingCtx.send({
    v: 1,
    type: 'propose',
    id: 'p-0',
    action: { op: 'trash', conversationId: 'c2' },
  });
  assert.deepEqual(pendingCtx.last(), {
    v: 1,
    type: 'refused',
    id: 'p-0',
    reason: REFUSALS.failed,
  });

  for (const resolve of resolvers) resolve();
  await Promise.all(inFlight);

  // 2. Confirmed cap refuses overflow instead of evicting earlier confirmed ids.
  const confirmedCtx = await greeted();
  for (let i = 0; i < MAX_CONFIRMED_PROPOSALS; i++) {
    await confirmedCtx.send({
      v: 1,
      type: 'propose',
      id: `c-${i}`,
      action: { op: 'done', conversationId: 'c1' },
    });
  }
  assert.equal(confirmedCtx.core.applied.length, MAX_CONFIRMED_PROPOSALS);

  await confirmedCtx.send({
    v: 1,
    type: 'propose',
    id: 'c-overflow',
    action: { op: 'done', conversationId: 'c1' },
  });
  assert.deepEqual(confirmedCtx.last(), {
    v: 1,
    type: 'refused',
    id: 'c-overflow',
    reason: REFUSALS.failed,
  });

  // Earliest confirmed id c-0 is STILL deduplicated and rejects fingerprint reuse.
  await confirmedCtx.send({
    v: 1,
    type: 'propose',
    id: 'c-0',
    action: { op: 'done', conversationId: 'c1' },
  });
  assert.deepEqual(confirmedCtx.last(), { v: 1, type: 'confirmed', id: 'c-0' });
  await confirmedCtx.send({
    v: 1,
    type: 'propose',
    id: 'c-0',
    action: { op: 'trash', conversationId: 'c2' },
  });
  assert.deepEqual(confirmedCtx.last(), {
    v: 1,
    type: 'refused',
    id: 'c-0',
    reason: REFUSALS.failed,
  });
  assert.equal(confirmedCtx.core.applied.length, MAX_CONFIRMED_PROPOSALS);
});
