import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import type { ThreadAction } from '../../data';
import { createAppPanelCore, NOT_YET, type AppPanelPorts, type HomePage } from './core';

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
  fire(): void;
}

function fakePorts(): Fake {
  let listener: (() => void) | undefined;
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
    fire: () => listener?.(),
  };
  return fake;
}

test('a section reads Home pages and keeps only that section, passing the cursor on', async () => {
  const ports = fakePorts();
  ports.pages = [
    { records: [rec('c1', 'Updates')], next: '1' },
    { records: [rec('c2', 'Receipts'), rec('c3', 'Receipts')], next: '2' },
    { records: [rec('c4', 'Updates')] },
  ];
  const core = createAppPanelCore(ports);
  const first = await core.readSection('Receipts', undefined, 50);
  assert.deepEqual(
    first.records.map(r => r.conversationId),
    ['c2', 'c3'],
  );
  assert.equal(first.next, '2');
  const last = await core.readSection('Receipts', first.next, 50);
  assert.deepEqual(last, { records: [] });
  assert.deepEqual(ports.homeCalls[0], { limit: 50 });
});

test('a proposed change goes through Thread/act with the panel’s id; a refusal carries the reason', async () => {
  const ports = fakePorts();
  const core = createAppPanelCore(ports);
  assert.deepEqual(await core.apply('op-1', { op: 'done', conversationId: 'c1' }), { ok: true });
  assert.deepEqual(await core.apply('op-2', { op: 'home', conversationId: 'c1' }), { ok: true });
  assert.deepEqual(await core.apply('op-3', { op: 'read', conversationId: 'c1', read: false }), {
    ok: true,
  });
  assert.deepEqual(ports.acts, [
    ['op-1', 'c1', { type: 'done' }],
    ['op-2', 'c1', { type: 'restore' }],
    ['op-3', 'c1', { type: 'unread' }],
  ]);
  ports.fail = new Error('The provider said no.');
  assert.deepEqual(await core.apply('op-4', { op: 'trash', conversationId: 'c1' }), {
    ok: false,
    reason: 'The provider said no.',
  });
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
  assert.deepEqual(ports.corrections, [
    { opId: 'op-1', conversationId: 'c1', section: 'Receipts', treatment: 'line' },
  ]);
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
