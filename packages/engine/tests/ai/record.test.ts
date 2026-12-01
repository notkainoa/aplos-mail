import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, StoreError, type StorePort } from '../../src/store';
import { laneExtensions } from '../../src/index';
import {
  fromPerson,
  JOB_SECTION,
  RECORD_BACKFILL_BATCH,
  type RecordWrite,
} from '../../src/ai/record';
import type { Job } from '../../src/ai/jobs';
import type { LaneInput } from '../../src/ports/content';
import type { MessageDeleteWrite, PlacementsWrite } from '../../src/store/port';
import { ACCOUNT, T0, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';

/*
 * The record (RETHINK.md Part 3 item 31): one row per conversation, written only inside `store.commit`, filled with
 * no model from `jobFor` for the newest email.
 */

const OWNER = accountWrite.address;

function open(file: ReturnType<typeof tempDb>, now = () => T0) {
  const store = openStore(file.open(), { now, extensions: laneExtensions() });
  return store;
}

function setup(store: StorePort) {
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
}

interface Rec {
  thread: string;
  decided_from: string;
  job: string;
  section: string;
  treatment: string;
  why: string;
  sure: number;
  decided_by: string;
  decided_at: number;
}

const records = (store: StorePort) =>
  store.read(q =>
    q
      .all<Rec & { [k: string]: string | number }>(
        `SELECT t.remote_id AS thread, r.decided_from, r.job, r.section, r.treatment, r.why, r.sure, r.decided_by,
          r.decided_at FROM thread_record r JOIN threads t ON t.id = r.thread_id ORDER BY t.remote_id`,
      )
      .map(r => ({ ...r })),
  );
const recordOf = (store: StorePort, thread: string) =>
  records(store).find(r => r.thread === thread);
const history = (store: StorePort) =>
  store.read(q =>
    q
      .all<{ thread: string; section: string; decided_from: string }>(
        `SELECT t.remote_id AS thread, h.section, h.decided_from FROM thread_record_history h
        JOIN threads t ON t.id = h.thread_id ORDER BY h.id`,
      )
      .map(r => ({ ...r })),
  );

const newsletter = (id: string, thread: string, minutes: number) =>
  msg(id, thread, minutes, {
    from: { address: 'no-reply@news.example', name: 'News' },
    subject: 'The weekly digest',
    snippet: 'This edition: three essays for subscribers.',
    hdr: { bulk: true, list: true },
  });
const fromOwner = (id: string, thread: string, minutes: number, to: string) =>
  msg(id, thread, minutes, {
    from: { address: OWNER },
    to: [{ address: to }],
    flags: { seen: true, flagged: false, draft: false, fromMe: true },
    folders: [{ folder: 'SENT' }],
  });
const ask = (id: string, thread: string, minutes: number, from: string) =>
  msg(id, thread, minutes, {
    from: { address: from, name: 'Ana' },
    subject: 'Re: the form',
    snippet: 'Could you sign the permission form by Friday?',
  });

function withFile(fn: (file: ReturnType<typeof tempDb>) => void) {
  const file = tempDb();
  try {
    fn(file);
  } finally {
    file.cleanup();
  }
}

test('a reply moves the whole conversation, and the earlier decision is kept as history', () =>
  withFile(file => {
    const store = open(file);
    setup(store);
    store.commit({ opId: 'p1', origin: 'sync', writes: [newsletter('m1', 't1', 1)] });
    assert.equal(recordOf(store, 't1')?.section, 'newsletters');
    store.commit({
      opId: 'p2',
      origin: 'sync',
      writes: [
        fromOwner('m2', 't1', 2, 'ana@mail.example'),
        ask('m3', 't1', 3, 'ana@mail.example'),
      ],
    });
    const rec = recordOf(store, 't1');
    assert.equal(rec?.decided_from, 'm3', 'the newest email decides');
    assert.equal(rec?.job, 'ask');
    assert.equal(rec?.section, 'needsYou');
    assert.equal(rec?.decided_by, 'facts');
    assert.deepEqual(history(store), [
      { thread: 't1', section: 'newsletters', decided_from: 'm1' },
    ]);
    store.close();
  }));

test('a conversation never has two sections', () =>
  withFile(file => {
    const store = open(file);
    setup(store);
    store.commit({
      opId: 'p1',
      origin: 'sync',
      writes: [newsletter('m1', 't1', 1), newsletter('m2', 't1', 2), msg('m3', 't2', 3)],
    });
    store.commit({
      opId: 'p2',
      origin: 'sync',
      writes: [ask('m4', 't1', 4, 'ana@mail.example'), newsletter('m5', 't2', 5)],
    });
    const rows = records(store);
    assert.deepEqual(
      rows.map(r => r.thread),
      ['t1', 't2'],
      'one record per conversation',
    );
    const perThread = store.read(q =>
      q.get<{ n: number }>(
        'SELECT max(c) AS n FROM (SELECT count(*) AS c FROM thread_record GROUP BY thread_id)',
      ),
    );
    assert.equal(perThread?.n, 1);
    const key = store.read(q =>
      q.get<{ pk: number }>(
        "SELECT pk FROM pragma_table_info('thread_record') WHERE name = 'thread_id'",
      ),
    );
    assert.equal(key?.pk, 1, 'the thread is the primary key');
    store.close();
  }));

test('replays of the same commit are no-ops, and the same mail again changes nothing', () =>
  withFile(file => {
    let now = T0;
    const store = open(file, () => now);
    setup(store);
    const page = {
      opId: 'p1',
      origin: 'sync' as const,
      writes: [newsletter('m1', 't1', 1), msg('m2', 't2', 2)],
    };
    const first = store.commit(page);
    const before = records(store);
    now += 60_000;
    const again = store.commit(page);
    assert.equal(again.replayed, true);
    assert.equal(again.seq, first.seq);
    // A resync page under a new op id: the same email decides the same, so nothing is written.
    store.commit({ ...page, opId: 'p1-resync' });
    assert.deepEqual(records(store), before);
    assert.deepEqual(history(store), []);
    store.close();
  }));

test('the record rolls back with a commit that fails', () =>
  withFile(file => {
    const store = open(file);
    setup(store);
    assert.throws(() =>
      store.commit({
        opId: 'bad',
        origin: 'sync',
        writes: [msg('m1', 't1', 1), { kind: 'record' } as unknown as RecordWrite],
      }),
    );
    assert.deepEqual(records(store), []);
    store.close();
  }));

test('the record survives a restart', () =>
  withFile(file => {
    const store = open(file);
    setup(store);
    store.commit({
      opId: 'p1',
      origin: 'sync',
      writes: [newsletter('m1', 't1', 1), msg('m2', 't2', 2)],
    });
    const before = records(store);
    assert.equal(before.length, 2);
    store.close();
    const reopened = open(file);
    assert.deepEqual(records(reopened), before);
    reopened.close();
  }));

test('with no model, mail from a person goes to Needs you in full, whatever its job', () =>
  withFile(file => {
    const store = open(file);
    setup(store);
    store.commit({
      opId: 'p1',
      origin: 'sync',
      writes: [
        msg('m1', 'newPerson', 1, { snippet: 'Hi, I read your post and wanted to say hello.' }),
        msg('m2', 'update', 2, {
          from: { address: 'ana@mail.example', name: 'Ana' },
          snippet: 'The meeting moved to Thursday.',
        }),
        fromOwner('m3', 'ask', 3, 'ana@mail.example'),
        ask('m4', 'ask', 4, 'ana@mail.example'),
      ],
    });
    const rows = records(store);
    assert.deepEqual(
      rows.map(r => [r.thread, r.section, r.treatment, r.why]),
      [
        ['ask', 'needsYou', 'full', 'Plain facts: a person wrote it.'],
        ['newPerson', 'needsYou', 'full', 'Plain facts: a person wrote it.'],
        ['update', 'needsYou', 'full', 'Plain facts: a person wrote it.'],
      ],
    );
    assert.deepEqual(
      rows.map(r => r.job),
      ['ask', 'newPerson', 'update'],
      "the job stays jobFor's",
    );
    store.close();
  }));

test('mail that is not from a person keeps its own section', () =>
  withFile(file => {
    const store = open(file);
    setup(store);
    store.commit({
      opId: 'p1',
      origin: 'sync',
      writes: [
        msg('m1', 'bulkAsk', 1, {
          from: { address: 'office@school.example', name: 'School' },
          snippet: 'Could you sign the permission form by Friday?',
          hdr: { bulk: true, list: true },
        }),
        msg('m2', 'noReply', 2, {
          from: { address: 'no-reply@shop.example', name: 'Ana' },
          snippet: 'Your order has shipped.',
        }),
      ],
    });
    for (const r of records(store)) {
      assert.equal(r.section, JOB_SECTION[r.job as Job], r.thread);
      assert.notEqual(r.why, 'Plain facts: a person wrote it.', r.thread);
    }
    assert.equal(recordOf(store, 'bulkAsk')?.job, 'ask');
    store.close();
  }));

test('a person is decided from the facts: list headers, an automated address or a bulk tab say otherwise', () => {
  const input = (over: Partial<LaneInput['message']>): LaneInput => ({
    message: {
      from: { address: 'ana@mail.example' },
      to: [],
      cc: [],
      date: 0,
      list: {},
      flags: { seen: false, flagged: false, draft: false, fromMe: false },
      roles: [],
      ...over,
    },
    self: [],
    knownCorrespondent: false,
    userReplied: false,
    userEndedThread: false,
  });
  assert.equal(fromPerson(input({})), true);
  assert.equal(fromPerson(input({ roles: ['inbox', 'important'] })), true);
  assert.equal(fromPerson(input({ list: { listId: '<l.example>' } })), false);
  assert.equal(fromPerson(input({ list: { listUnsubscribe: '<https://x.example/u>' } })), false);
  for (const address of [
    'no-reply@x.example',
    'DoNotReply@x.example',
    'mailer-daemon@x.example',
    'noreply+bills@x.example',
    'no-reply-billing@x.example',
  ])
    assert.equal(fromPerson(input({ from: { address } })), false, address);
  for (const role of [
    'category.promotions',
    'category.social',
    'category.updates',
    'category.forums',
  ] as const)
    assert.equal(fromPerson(input({ roles: [role] })), false, role);
  assert.equal(fromPerson(input({ list: { autoSubmitted: 'auto-replied' } })), false);
  assert.equal(fromPerson(input({ list: { autoSubmitted: 'no' } })), true);
  assert.equal(fromPerson(input({ list: { precedence: 'Bulk' } })), false);
  assert.equal(fromPerson(input({ from: { address: 'ana+work@mail.example' } })), true);
  assert.equal(fromPerson(input({ from: undefined })), false);
});

test('a mailbox stored before the record gets its records on later sync commits, a bounded batch each', () =>
  withFile(file => {
    const before = openStore(file.open(), { now: () => T0 });
    setup(before);
    const old = Array.from({ length: RECORD_BACKFILL_BATCH + 50 }, (_, n) =>
      msg(`m${n}`, `t${n}`, n),
    );
    before.commit({ opId: 'old', origin: 'sync', writes: old });
    assert.equal(records(before).length, 0);
    before.close();

    const store = open(file);
    store.commit({ opId: 'own', origin: 'local', writes: [] });
    assert.equal(records(store).length, 0, "the owner's own commits carry no batch");
    store.commit({ opId: 'tick1', origin: 'sync', writes: [...folderWrites] });
    assert.equal(records(store).length, RECORD_BACKFILL_BATCH);
    store.commit({ opId: 'tick2', origin: 'sync', writes: [...folderWrites] });
    assert.equal(records(store).length, RECORD_BACKFILL_BATCH + 50);
    const mark = store.read(q =>
      q.get<{ value: string }>("SELECT value FROM meta WHERE key = 'record_backfill'"),
    );
    assert.equal(mark?.value, 'done');
    store.close();
  }));

test('a record write goes through the commit, and the plain facts never replace a correction', () =>
  withFile(file => {
    const store = open(file);
    setup(store);
    store.commit({ opId: 'p1', origin: 'sync', writes: [newsletter('m1', 't1', 1)] });
    const correction: RecordWrite = {
      kind: 'record',
      accountId: ACCOUNT,
      remoteThreadId: 't1',
      decidedFrom: 'm1',
      job: 'other',
      section: 'everythingElse',
      treatment: 'hidden',
      why: 'You moved it.',
      sure: true,
      decidedBy: 'you',
    };
    store.commit({ opId: 'fix', origin: 'local', writes: [correction] });
    store.commit({ opId: 'p2', origin: 'sync', writes: [newsletter('m2', 't1', 2)] });
    const rec = recordOf(store, 't1');
    assert.equal(rec?.decided_by, 'you');
    assert.equal(rec?.section, 'everythingElse');
    assert.equal(history(store).length, 1);
    assert.throws(
      () =>
        store.commit({
          opId: 'missing',
          origin: 'local',
          writes: [{ ...correction, remoteThreadId: 'nope' }],
        }),
      (err: unknown) => err instanceof StoreError && err.code === 'notFound',
    );
    assert.throws(
      () =>
        store.commit({
          opId: 'model',
          origin: 'local',
          writes: [{ ...correction, decidedBy: 'thinking' }],
        }),
      (err: unknown) => err instanceof StoreError && err.code === 'invalid',
    );
    store.close();
  }));

const PROMOTIONS = {
  kind: 'folder',
  accountId: ACCOUNT,
  remoteId: 'CATEGORY_PROMOTIONS',
  name: 'Promotions',
  role: 'category.promotions',
  folderKind: 'system',
} as const;
const update = (id: string, thread: string, minutes: number) =>
  msg(id, thread, minutes, {
    from: { address: 'ana@mail.example', name: 'Ana' },
    snippet: 'The meeting moved to Thursday.',
  });
const toPromotions = (remoteId: string): PlacementsWrite => ({
  kind: 'placements',
  accountId: ACCOUNT,
  target: { remoteId },
  add: [{ folder: 'CATEGORY_PROMOTIONS' }],
  remove: [],
});
const toTrash = (remoteId: string): PlacementsWrite => ({
  kind: 'placements',
  accountId: ACCOUNT,
  target: { remoteId },
  add: [{ folder: 'TRASH' }],
  remove: ['INBOX'],
});
const del = (remoteId: string): MessageDeleteWrite => ({
  kind: 'messageDelete',
  accountId: ACCOUNT,
  remoteId,
});

function threeThreads(store: StorePort) {
  setup(store);
  store.commit({
    opId: 'seed',
    origin: 'sync',
    writes: [
      PROMOTIONS,
      update('a1', 'tab', 1),
      newsletter('b1', 'newest', 1),
      update('b2', 'newest', 2),
      newsletter('c0', 'trash', 1),
      update('c1', 'trash', 2),
      update('d1', 'last', 1),
      fromOwner('d2', 'last', 2, 'ana@mail.example'),
    ],
  });
}

test('a Gmail tab change, deleting or trashing the newest email, re-decide the conversation in the same commit', () =>
  withFile(file => {
    const store = open(file);
    threeThreads(store);
    for (const t of ['tab', 'newest', 'trash'])
      assert.equal(recordOf(store, t)?.section, 'needsYou', t);
    store.commit({ opId: 'tab', origin: 'sync', writes: [toPromotions('a1')] });
    const tab = recordOf(store, 'tab');
    assert.notEqual(tab?.section, 'needsYou');
    assert.equal(tab?.section, JOB_SECTION[tab!.job as Job]);
    store.commit({ opId: 'del', origin: 'sync', writes: [del('b2')] });
    assert.equal(recordOf(store, 'newest')?.decided_from, 'b1');
    assert.notEqual(recordOf(store, 'newest')?.section, 'needsYou');
    store.commit({ opId: 'bin', origin: 'local', writes: [toTrash('c1')] });
    assert.equal(recordOf(store, 'trash')?.decided_from, 'c0');
    assert.deepEqual(
      history(store).map(h => [h.thread, h.section, h.decided_from]),
      [
        ['tab', 'needsYou', 'a1'],
        ['newest', 'needsYou', 'b2'],
        ['trash', 'needsYou', 'c1'],
      ],
    );
    store.close();
  }));

test('when no inbound email is left the record moves to history; a deleted conversation takes it along', () =>
  withFile(file => {
    const store = open(file);
    threeThreads(store);
    store.commit({ opId: 'last', origin: 'sync', writes: [del('d1')] });
    assert.equal(recordOf(store, 'last'), undefined);
    assert.deepEqual(
      history(store).map(h => [h.thread, h.decided_from]),
      [['last', 'd1']],
    );
    store.commit({ opId: 'gone', origin: 'sync', writes: [del('a1')] });
    assert.equal(recordOf(store, 'tab'), undefined);
    assert.equal(records(store).length, 2);
    store.close();
  }));

test('a correction survives a tab change, a deleted newest email and a deleted last inbound email', () =>
  withFile(file => {
    const store = open(file);
    threeThreads(store);
    const fix = (remoteThreadId: string, decidedFrom: string): RecordWrite => ({
      kind: 'record',
      accountId: ACCOUNT,
      remoteThreadId,
      decidedFrom,
      job: 'other',
      section: 'everythingElse',
      treatment: 'hidden',
      why: 'You moved it.',
      sure: true,
      decidedBy: 'you',
    });
    store.commit({
      opId: 'fix',
      origin: 'local',
      writes: [fix('tab', 'a1'), fix('newest', 'b2'), fix('last', 'd1')],
    });
    store.commit({
      opId: 'changes',
      origin: 'sync',
      writes: [toPromotions('a1'), del('b2'), del('d1')],
    });
    for (const t of ['tab', 'newest', 'last']) {
      assert.equal(recordOf(store, t)?.decided_by, 'you', t);
      assert.equal(recordOf(store, t)?.section, 'everythingElse', t);
    }
    store.close();
  }));

test('replaying a commit that re-decided or removed records changes nothing', () =>
  withFile(file => {
    const store = open(file);
    threeThreads(store);
    const writes = [toPromotions('a1'), del('b2'), del('d1')];
    store.commit({ opId: 'changes', origin: 'sync', writes });
    const after = [records(store), history(store)];
    assert.equal(store.commit({ opId: 'changes', origin: 'sync', writes }).replayed, true);
    store.commit({ opId: 'again', origin: 'sync', writes });
    assert.deepEqual([records(store), history(store)], after);
    store.close();
  }));
