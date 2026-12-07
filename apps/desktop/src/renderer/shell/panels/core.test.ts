import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import type { CoreToPanel, PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import type { RecordsChanged, ThreadAction } from '../../data';
import { createAppPanelCore, NOT_YET, type AppPanelPorts, type HomePage } from './core';
import { fakeRecord } from './fake-core';
import { grantFor } from './grant';
import { createPanelWall } from './wall';

function rec(id: string, section: string, short = 'A note from test.example'): PanelRecord {
  return {
    conversationId: id,
    accountId: 'acct-1',
    decidedFrom: `${id}-m1`,
    job: 'update',
    section,
    treatment: 'line',
    short,
  } as PanelRecord;
}

interface Fake extends AppPanelPorts {
  pages: HomePage[];
  records: Map<string, PanelRecord>;
  acts: [string, string, ThreadAction][];
  corrections: unknown[];
  homeCalls: unknown[];
  fail?: Error;
  fire(changed?: RecordsChanged): void;
}

function fakePorts(): Fake {
  let listener: ((changed: RecordsChanged) => void) | undefined;
  const fake: Fake = {
    pages: [],
    records: new Map(),
    acts: [],
    corrections: [],
    homeCalls: [],
    async home(args) {
      fake.homeCalls.push(args);
      const index = args.after === undefined ? 0 : Number(args.after);
      return fake.pages[index] ?? { records: [] };
    },
    async get(id) {
      const found = fake.records.get(id);
      if (!found) throw new Error('not found');
      return found;
    },
    async correct(args) {
      fake.corrections.push(args);
    },
    async act(opId, id, action) {
      if (fake.fail) throw fake.fail;
      fake.acts.push([opId, id, action]);
    },
    subscribe(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    open: () => undefined,
    fire: (changed = { conversationIds: [], accountIds: [], all: true }) => listener?.(changed),
  };
  return fake;
}

test('a section reads Home pages and keeps only that section, behind a cursor that names nothing', async () => {
  const ports = fakePorts();
  ports.pages = [
    { records: [rec('c1', 'Updates')], next: '1' },
    { records: [rec('c2', 'Receipts'), rec('c3', 'Receipts')], next: '2' },
    { records: [rec('c4', 'Updates')] },
  ];
  const core = createAppPanelCore(ports);
  const first = await core.readSection('Receipts', undefined, 5_000);
  assert.deepEqual(
    first.records.map(r => r.conversationId),
    ['c2', 'c3'],
  );
  assert.ok(first.next !== undefined && first.next !== '2', 'the panel never sees Home’s cursor');
  const last = await core.readSection('Receipts', first.next, 50);
  assert.deepEqual(last, { records: [] });
  assert.deepEqual(ports.homeCalls, [
    { limit: 1_000 },
    { after: '1', limit: 1_000 },
    { after: '2', limit: 50 },
  ]);
  assert.deepEqual(await core.readSection('Receipts', 'Updates|1|c4', 50), { records: [] });
  assert.equal(ports.homeCalls.length, 3, 'a made-up cursor reads nothing');
});

test('a proposed change goes through Thread/act with the panel’s id; a refusal carries the reason', async () => {
  const ports = fakePorts();
  const core = createAppPanelCore(ports);
  assert.deepEqual(await core.apply('op-1', { op: 'done', conversationId: 'c1' }), { ok: true });
  assert.deepEqual(await core.apply('op-2', { op: 'home', conversationId: 'c1' }), { ok: true });
  assert.deepEqual(await core.apply('op-3', { op: 'read', conversationId: 'c1', read: false }), {
    ok: true,
  });
  assert.deepEqual(
    ports.acts.map(([, id, action]) => [id, action]),
    [
      ['c1', { type: 'done' }],
      ['c1', { type: 'restore' }],
      ['c1', { type: 'unread' }],
    ],
  );
  ports.fail = new Error('The provider said no.');
  assert.deepEqual(await core.apply('op-4', { op: 'trash', conversationId: 'c1' }), {
    ok: false,
    reason: 'The provider said no.',
  });
});

test('each frame’s proposals get fresh engine ids, so a reloaded panel’s op-1 is a new change', async () => {
  const ports = fakePorts();
  const first = createAppPanelCore(ports);
  await first.apply('op-1', { op: 'done', conversationId: 'c1' });
  await first.apply('op-1', { op: 'done', conversationId: 'c1' });
  await createAppPanelCore(ports).apply('op-1', { op: 'done', conversationId: 'c1' });
  const [a, retry, reloaded] = ports.acts.map(([opId]) => opId);
  assert.equal(a, retry, 'a retry keeps its id');
  assert.notEqual(a, reloaded);
  assert.notEqual(a, 'op-1');
});

test('send, forward and delete forever are refused, nothing is acted on', async () => {
  const ports = fakePorts();
  const core = createAppPanelCore(ports);
  assert.deepEqual(await core.apply('op-1', { op: 'send', draftId: 'd1' }), {
    ok: false,
    reason: NOT_YET,
  });
  assert.deepEqual(await core.apply('op-2', { op: 'deleteForever', conversationId: 'c1' }), {
    ok: false,
    reason: NOT_YET,
  });
  assert.equal(ports.acts.length, 0);
});

test('a correction keeps the record’s current treatment when the panel names only a section', async () => {
  const ports = fakePorts();
  ports.records.set('c1', rec('c1', 'Updates'));
  const core = createAppPanelCore(ports);
  const answer = await core.apply('op-1', {
    op: 'correct',
    conversationId: 'c1',
    section: 'Receipts',
  });
  assert.deepEqual(answer, { ok: true });
  assert.deepEqual(
    ports.corrections.map(c => ({ ...(c as object), opId: undefined })),
    [{ opId: undefined, conversationId: 'c1', section: 'Receipts', treatment: 'line' }],
  );
});

test('a Record change pushes what moved or went among the records the panel has seen', async () => {
  const ports = fakePorts();
  ports.pages = [{ records: [rec('c1', 'Updates'), rec('c2', 'Updates'), rec('c3', 'Updates')] }];
  const core = createAppPanelCore(ports);
  await core.readSection('Updates', undefined, 50);
  const heard: RecordChange[][] = [];
  const stop = core.onChange(changes => heard.push(changes));
  ports.records.set('c1', rec('c1', 'Receipts'));
  ports.records.set('c2', rec('c2', 'Updates'));
  ports.fire();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(heard, [
    [
      { change: 'moved', record: rec('c1', 'Receipts'), from: 'Updates' },
      { change: 'removed', conversationId: 'c3', section: 'Updates' },
    ],
  ]);
  stop();
});

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('a change re-reads only the seen records it names, by conversation or by account', async () => {
  const ports = fakePorts();
  ports.pages = [
    { records: [rec('c1', 'Updates'), { ...rec('c2', 'Updates'), accountId: 'acct-2' }] },
  ];
  const core = createAppPanelCore(ports);
  await core.readSection('Updates', undefined, 50);
  const heard: RecordChange[][] = [];
  core.onChange(changes => heard.push(changes));
  const asked: string[] = [];
  const get = ports.get;
  ports.get = id => {
    asked.push(id);
    return get(id);
  };
  ports.records.set('c1', rec('c1', 'Updates', 'Changed at test.example'));
  const c2 = { ...rec('c2', 'Receipts'), accountId: 'acct-2' };
  ports.records.set('c2', c2);
  ports.records.set('c9', rec('c9', 'Updates'));
  ports.fire({ conversationIds: ['c2', 'c9'], accountIds: [] });
  await tick();
  assert.deepEqual(asked, ['c2'], 'c9 was never seen, so it waits for the next read');
  assert.deepEqual(heard.pop(), [{ change: 'moved', record: c2, from: 'Updates' }]);
  asked.length = 0;
  ports.fire({ conversationIds: [], accountIds: ['acct-1'] });
  await tick();
  assert.deepEqual(asked, ['c1'], 'acct-2’s c2 is not read');
  assert.deepEqual(heard.pop(), [
    { change: 'moved', record: rec('c1', 'Updates', 'Changed at test.example') },
  ]);
});

test('the wall forwards a record change only inside the panel’s grant', async () => {
  const manifest = PanelManifest.parse({
    name: 'triage',
    title: 'Triage',
    mail: ['Updates'],
    depth: 'record',
    commands: [],
    irreversible: [],
  });
  const ports = fakePorts();
  ports.pages = [{ records: [fakeRecord('c-in', 'Updates'), fakeRecord('c-out', 'Receipts')] }];
  const core = createAppPanelCore(ports);
  await core.readSection('Updates', undefined, 50);
  await core.readSection('Receipts', undefined, 50);
  const posted: CoreToPanel[] = [];
  const wall = createPanelWall({
    manifest,
    grant: grantFor(manifest)!,
    core,
    post: message => posted.push(message),
  });
  await wall.receive({ v: 1, type: 'hello', panel: 'triage' });
  const inside = fakeRecord('c-in', 'Updates', { short: 'Changed at test.example' });
  ports.records.set('c-in', inside);
  ports.records.set('c-out', fakeRecord('c-out', 'Receipts', { short: 'Changed at test.example' }));
  ports.fire({ conversationIds: ['c-in', 'c-out'], accountIds: [] });
  await tick();
  ports.fire({ conversationIds: ['c-out'], accountIds: [] });
  await tick();
  const changed = posted.filter(m => m.type === 'changed');
  assert.deepEqual(changed, [
    { v: 1, type: 'changed', changes: [{ change: 'moved', record: inside }] },
  ]);
  assert.ok(!JSON.stringify(posted).includes('c-out'), 'nothing about c-out reaches the panel');
});
