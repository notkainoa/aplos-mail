import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeBlockFiles } from '../../../../apps/desktop/src/host/blocks/files';
import { framesOf, testEngine } from '../runtime.helpers';
import {
  ContractError,
  Frame,
  RECORD_CHANGED_MAX as CONTRACT_RECORD_CHANGED_MAX,
  getMethod,
  type Output,
} from '@aplos/contract';
import { RECORD_CHANGED_MAX } from '../../src/runtime/frames';
import { STATE_COALESCE_MS } from '../../src/index';
import { SectionName } from '@aplos/contract/panels/manifest';
import { BLOCK_NAME } from '../../src/blocks/folders';
import { openStore, type StorePort } from '../../src/store';
import { laneExtensions } from '../../src/index';
import type { MethodContext } from '../../src/methods/types';
import type { RecordWrite } from '../../src/ai/record';
import { recordCorrect, recordGet, recordHome, recordUndo } from '../../src/ai/impl/record-api';
import { ACCOUNT, T0, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';

function demoStore(file: ReturnType<typeof tempDb>) {
  let tick = 0;
  const store = openStore(file.open(), {
    now: () => T0 + ++tick * 1000,
    extensions: laneExtensions(),
  });
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  return store;
}

function withStore(fn: (store: StorePort) => void) {
  const file = tempDb();
  const store = demoStore(file);
  try {
    fn(store);
  } finally {
    store.close();
    file.cleanup();
  }
}

/** An engine the host gave no block folder: Home falls back to the shipped `home` order. */
async function withStoreAsync(fn: (store: StorePort) => Promise<void>) {
  const file = tempDb();
  const store = demoStore(file);
  try {
    await fn(store);
  } finally {
    store.close();
    file.cleanup();
  }
}

const ctxOf = (store: StorePort, scopes = ['read', 'triage']) =>
  ({ services: { store }, caller: { kind: 'window', scopes } }) as unknown as MethodContext;

const id = (thread: string) => `${ACCOUNT}:${thread}`;

/** Demo mail: one email per thread, then a model's record for it in `section`. */
function seed(store: StorePort, threads: readonly [string, string][]) {
  store.commit({
    opId: `mail:${threads[0]![0]}`,
    origin: 'sync',
    writes: threads.map(([t], i) => msg(`m-${t}`, t, i + 1)),
  });
  const writes: RecordWrite[] = threads.map(([t, section]) => ({
    kind: 'record',
    accountId: ACCOUNT,
    remoteThreadId: t,
    decidedFrom: `m-${t}`,
    job: 'update',
    mailKind: 'shipping',
    section,
    treatment: 'brief',
    short: 'Your parcel arrives Thursday.',
    facts: [{ name: 'tracking number', value: 'ZX-0042-TEST' }],
    why: 'It tells you when a parcel arrives.',
    confidence: 0.9,
    sure: true,
    decidedBy: 'decisions',
    model: 'model-a',
  }));
  store.commit({ opId: `records:${threads[0]![0]}`, origin: 'system', writes });
}

const parses = (method: string, out: unknown) =>
  assert.ok(
    getMethod(method).output.safeParse(out).success,
    `${method} output matches the contract`,
  );

test('Record/get returns the panel record: short version, facts, treatment, job, section, reason, sure', () => {
  withStore(store => {
    seed(store, [['t1', 'updates']]);
    const out = recordGet({ conversationId: id('t1') }, ctxOf(store));
    parses('Record/get', out);
    const r = out.record;
    assert.equal(r.conversationId, id('t1'));
    assert.equal(r.decidedFrom, 'm-t1');
    assert.equal(r.job, 'update');
    assert.equal(r.kind, 'shipping');
    assert.equal(r.section, 'updates');
    assert.equal(r.treatment, 'brief');
    assert.equal(r.short, 'Your parcel arrives Thursday.');
    assert.deepEqual(r.facts, [{ name: 'tracking number', value: 'ZX-0042-TEST' }]);
    assert.equal(r.why, 'It tells you when a parcel arrives.');
    assert.equal(r.sure, true);
    assert.equal(r.decidedBy, 'decisions');
    assert.equal(r.headers.from.address, 'sender-m-t1@mail.example');
    assert.equal(r.headers.subject, 'Subject t1');
    assert.equal(r.headers.unread, true);
    assert.equal(r.headers.messageCount, 1);
    assert.throws(() => recordGet({ conversationId: id('nope') }, ctxOf(store)), {
      type: 'notFound',
    });
  });
});

test('Record/home groups records in home order, newest first, then other sections by name', async () => {
  await withStoreAsync(async store => {
    seed(store, [
      ['t1', 'updates'],
      ['t2', 'needsYou'],
      ['t3', 'updates'],
      ['t4', 'soccer'],
      ['t5', 'aardvark'],
    ]);
    const shipped = await recordHome({}, ctxOf(store));
    parses('Record/home', shipped);
    assert.deepEqual(shipped.order.slice(0, 4), ['needsYou', 'updates', 'newPeople', 'waitingOn']);
    assert.deepEqual(shipped.order.slice(4), ['aardvark', 'soccer']);
    const threads = (out: typeof shipped) => out.records.map(r => r.conversationId.split(':')[1]);
    assert.deepEqual(threads(shipped), ['t2', 't3', 't1', 't5', 't4']);
    assert.equal(shipped.next, undefined);
  });
});

/** The real engine over a block folder of yours, through the real loader. */
async function engineWithHome(t: TestContext, home: string) {
  const root = await mkdtemp(join(tmpdir(), 'aplos-record-home-'));
  await writeFile(join(root, 'home.json'), home);
  await mkdir(join(root, 'sections'));
  await writeFile(
    join(root, 'sections', 'soccer.json'),
    '{ "title": "Soccer", "match": { "sender": "coach@club.example" } }\n',
  );
  const file = tempDb();
  const store = demoStore(file);
  const rig = await testEngine({ store, ports: { blockFiles: { user: nodeBlockFiles(root) } } });
  t.after(async () => {
    await rig.cleanup();
    file.cleanup();
    await rm(root, { recursive: true, force: true });
  });
  return { store, session: rig.engine.connect() };
}

test('Record/home follows the loaded home file, then the other section files by name', async t => {
  const { store, session } = await engineWithHome(
    t,
    '{ "sections": ["soccer", "updates", "needsYou"] }\n',
  );
  seed(store, [
    ['t1', 'updates'],
    ['t2', 'needsYou'],
    ['t3', 'soccer'],
    ['t4', 'aardvark'],
  ]);
  const out = (await session.call('Record/home', {})) as Output<'Record/home'>;
  assert.deepEqual(out.order, [
    'soccer',
    'updates',
    'needsYou',
    'everythingElse',
    'newPeople',
    'newsletters',
    'records',
    'waitingOn',
    'aardvark',
  ]);
  assert.deepEqual(
    out.records.map(r => r.conversationId),
    ['t3', 't1', 't2', 't4'].map(id),
  );
});

test('Record/home pages 10,000 conversations without gaps or repeats', async () => {
  await withStoreAsync(async store => {
    const sections = ['needsYou', 'updates', 'newsletters', 'records'];
    for (let b = 0; b < 20; b++) {
      const batch: [string, string][] = [];
      for (let i = 0; i < 500; i++) batch.push([`t${b * 500 + i}`, sections[(b * 500 + i) % 4]!]);
      seed(store, batch);
    }
    const started = performance.now();
    const seen: string[] = [];
    const order: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await recordHome({ after, limit: 500 }, ctxOf(store));
      for (const r of page.records) {
        seen.push(r.conversationId);
        if (order.at(-1) !== r.section) order.push(r.section);
      }
      after = page.next;
      pages++;
    } while (after);
    const ms = performance.now() - started;
    assert.equal(pages, 20);
    assert.equal(new Set(seen).size, 10_000);
    assert.deepEqual(order, ['needsYou', 'updates', 'newsletters', 'records']);
    console.log(`Record/home: 10,000 conversations in ${pages} pages, ${ms.toFixed(0)} ms`);
    assert.ok(ms < 5_000, `paging took ${ms} ms`);
  });
});

const recordChanges = (store: StorePort, seq: number) =>
  store
    .read(q =>
      q.all<{ id: string; op: string }>(
        "SELECT id, op FROM changes WHERE seq = ? AND type = 'Record'",
        seq,
      ),
    )
    .map(r => ({ ...r }));

test('a record change lands as a Record change for its conversation', () => {
  withStore(store => {
    const { seq } = store.commit({ opId: 'mail', origin: 'sync', writes: [msg('m1', 't1', 1)] });
    assert.deepEqual(recordChanges(store, seq), [{ id: id('t1'), op: 'u' }]);
    const moved = recordCorrect(
      { opId: 'fix', conversationId: id('t1'), section: 'records', treatment: 'hidden' },
      ctxOf(store),
    );
    assert.deepEqual(recordChanges(store, moved.receipt.appliedState.seq), [
      { id: id('t1'), op: 'u' },
    ]);
    const mine = msg('m2', 't2', 2, {
      flags: { seen: true, flagged: false, draft: false, fromMe: true },
    });
    store.commit({ opId: 'mail-2', origin: 'sync', writes: [mine, msg('m3', 't2', 3)] });
    const gone = store.commit({
      opId: 'delete',
      origin: 'sync',
      writes: [{ kind: 'messageDelete', accountId: ACCOUNT, remoteId: 'm3' }],
    });
    assert.deepEqual(recordChanges(store, gone.seq), [{ id: id('t2'), op: 'd' }]);
  });
});

test('Record/correct fixes one conversation and returns its undo and offers; Record/undo puts it back', () => {
  withStore(store => {
    seed(store, [['t1', 'updates']]);
    const before = recordGet({ conversationId: id('t1') }, ctxOf(store)).record;
    const args = {
      opId: 'fix-1',
      conversationId: id('t1'),
      section: 'everythingElse',
      treatment: 'hidden' as const,
    };
    const out = recordCorrect(args, ctxOf(store));
    parses('Record/correct', out);
    assert.equal(out.receipt.undoable, true);
    assert.ok(out.undo);
    assert.equal(out.undo.conversationId, id('t1'));
    const after = recordGet({ conversationId: id('t1') }, ctxOf(store)).record;
    assert.equal(after.section, 'everythingElse');
    assert.equal(after.treatment, 'hidden');
    assert.equal(after.job, 'update');
    assert.equal(after.decidedBy, 'you');
    const offers = out.offers.map(o => `${o.scope}:${o.kind}:${o.name}`);
    assert.ok(offers.includes('sender:section:everythingElse'));
    assert.ok(offers.includes('kind:treatment:hidden-shipping'));
    assert.deepEqual(JSON.parse(out.offers[0]!.block), {
      match: { sender: 'sender-m-t1@mail.example' },
    });
    assert.equal(recordCorrect(args, ctxOf(store)).undo, null);
    const undone = recordUndo({ opId: 'undo-1', undo: out.undo }, ctxOf(store));
    parses('Record/undo', undone);
    const back = recordGet({ conversationId: id('t1') }, ctxOf(store)).record;
    assert.deepEqual({ ...back, decidedAt: 0 }, { ...before, decidedAt: 0 });
    assert.deepEqual(recordUndo({ opId: 'undo-1', undo: out.undo }, ctxOf(store)), undone);
  });
});

test('an undo after a later correction is a conflict and leaves the later one', () => {
  withStore(store => {
    seed(store, [['t1', 'updates']]);
    const fix = (opId: string, section: string) =>
      recordCorrect({ opId, conversationId: id('t1'), section, treatment: 'full' }, ctxOf(store));
    const first = fix('fix-1', 'everythingElse');
    const second = fix('fix-2', 'needsYou');
    assert.ok(first.undo && second.undo);
    assert.throws(
      () => recordUndo({ opId: 'undo-1', undo: first.undo! }, ctxOf(store)),
      (e: unknown) => e instanceof ContractError && e.type === 'conflict',
    );
    assert.equal(recordGet({ conversationId: id('t1') }, ctxOf(store)).record.section, 'needsYou');
    recordUndo({ opId: 'undo-2', undo: second.undo }, ctxOf(store));
    assert.equal(
      recordGet({ conversationId: id('t1') }, ctxOf(store)).record.section,
      'everythingElse',
    );
  });
});

test('a caller without read gets no sender offer', () => {
  withStore(store => {
    seed(store, [['t1', 'updates']]);
    const out = recordCorrect(
      { opId: 'fix-1', conversationId: id('t1'), section: 'everythingElse', treatment: 'hidden' },
      ctxOf(store, ['triage']),
    );
    assert.ok(out.offers.length > 0);
    assert.ok(out.offers.every(o => o.scope === 'kind'));
  });
});

test('the contract takes every section name the block loader takes, and only those', () => {
  const names = [
    'needsYou',
    'Soccer',
    '2026',
    'my_list',
    'a-b',
    '_list',
    '-list',
    'a.b',
    'a|b',
    '',
    'x'.repeat(64),
    'x'.repeat(65),
  ];
  for (const name of names)
    assert.equal(SectionName.safeParse(name).success, BLOCK_NAME.test(name), name);
});

test('Record/home lists a section whose name has an underscore or a capital first letter', async () => {
  await withStoreAsync(async store => {
    seed(store, [
      ['t1', 'My_list'],
      ['t2', 'Soccer'],
    ]);
    const out = await recordHome({}, ctxOf(store));
    parses('Record/home', out);
    assert.deepEqual(out.records.map(r => r.section).sort(), ['My_list', 'Soccer']);
  });
});

test('Record/changed names the conversations a commit touched, and the accounts a backfill page touched', async t => {
  const file = tempDb();
  const rig = await testEngine({ store: demoStore(file) });
  t.after(async () => {
    await rig.cleanup();
    file.cleanup();
  });
  const frames = framesOf(rig.engine.connect());
  const store = rig.engine.services.store;
  store.commit({ opId: 'mail', origin: 'sync', writes: [msg('m1', 't1', 1), msg('m2', 't2', 2)] });
  rig.clock.advance(STATE_COALESCE_MS);
  const [changed, state] = frames.splice(0);
  assert.ok(Frame.safeParse(changed).success);
  assert.equal(changed!.frame, 'Record/changed');
  assert.deepEqual(changed!.frame === 'Record/changed' && changed!.conversationIds.sort(), [
    id('t1'),
    id('t2'),
  ]);
  assert.deepEqual(changed!.frame === 'Record/changed' && changed!.accountIds, []);
  assert.equal(state!.frame, 'state');

  store.commit({ opId: 'page', origin: 'sync', changes: 'coarse', writes: [msg('m3', 't3', 3)] });
  rig.clock.advance(STATE_COALESCE_MS);
  const backfill = frames.find(f => f.frame === 'Record/changed');
  assert.deepEqual(backfill?.frame === 'Record/changed' && backfill, {
    ...backfill,
    conversationIds: [],
    accountIds: [ACCOUNT],
  });

  frames.length = 0;
  store.commit({
    opId: 'gone',
    origin: 'sync',
    writes: [{ kind: 'messageDelete', accountId: ACCOUNT, remoteId: 'm1' }],
  });
  rig.clock.advance(STATE_COALESCE_MS);
  const gone = frames.find(f => f.frame === 'Record/changed');
  assert.deepEqual(gone?.frame === 'Record/changed' && gone.conversationIds, [id('t1')]);

  frames.length = 0;
  store.commit({
    opId: 'remove',
    origin: 'local',
    writes: [{ kind: 'accountRemove', accountId: ACCOUNT }],
  });
  rig.clock.advance(STATE_COALESCE_MS);
  const removed = frames.find(f => f.frame === 'Record/changed');
  assert.deepEqual(removed?.frame === 'Record/changed' && removed.accountIds, [ACCOUNT]);
});

test('past RECORD_CHANGED_MAX conversations, Record/changed names their accounts instead', async t => {
  const file = tempDb();
  const rig = await testEngine({ store: demoStore(file) });
  t.after(async () => {
    await rig.cleanup();
    file.cleanup();
  });
  assert.equal(RECORD_CHANGED_MAX, CONTRACT_RECORD_CHANGED_MAX);
  const frames = framesOf(rig.engine.connect());
  const ids = Array.from({ length: RECORD_CHANGED_MAX + 1 }, (_, i) => id(`t${i}`));
  rig.engine.services.frames.changed({ Record: 1 }, { conversationIds: ids, accountIds: [] });
  rig.clock.advance(STATE_COALESCE_MS);
  const changed = frames.find(f => f.frame === 'Record/changed');
  assert.ok(Frame.safeParse(changed).success);
  assert.deepEqual(changed?.frame === 'Record/changed' && changed, {
    ...changed,
    conversationIds: [],
    accountIds: [ACCOUNT],
  });
});

test("Home's sort key follows the thread's newest email, so new mail brings a conversation to the top", async () => {
  await withStoreAsync(async store => {
    seed(store, [
      ['t1', 'updates'],
      ['t2', 'updates'],
    ]);
    const first = await recordHome({}, ctxOf(store));
    assert.deepEqual(
      first.records.map(r => r.conversationId),
      [id('t2'), id('t1')],
    );
    const mine = msg('m-t1-reply', 't1', 9, {
      flags: { seen: true, flagged: false, draft: false, fromMe: true },
    });
    store.commit({ opId: 'reply', origin: 'sync', writes: [mine] });
    const out = await recordHome({}, ctxOf(store));
    assert.deepEqual(
      out.records.map(r => r.conversationId),
      [id('t1'), id('t2')],
    );
    const stale = store.read(q =>
      q.get<{ n: number }>(
        'SELECT count(*) AS n FROM thread_record r JOIN threads t ON t.id = r.thread_id WHERE r.last_date != t.last_date',
      ),
    );
    assert.equal(stale?.n, 0);
  });
});

test('Record/home enforces Home membership (Done, Later, due-Later, Trash, Undo) and emits Record invalidations', async t => {
  const file = tempDb();
  const rig = await testEngine({ store: demoStore(file) });
  t.after(async () => {
    await rig.cleanup();
    file.cleanup();
  });
  const session = rig.engine.connect();
  const frames = framesOf(session);
  const store = rig.engine.services.store;
  seed(store, [
    ['t1', 'needsYou'],
    ['t2', 'updates'],
    ['t3', 'needsYou'],
    ['t4', 'updates'],
  ]);
  rig.clock.advance(STATE_COALESCE_MS);
  frames.length = 0;

  const homeIds = async () =>
    ((await session.call('Record/home', {})) as Output<'Record/home'>).records.map(
      r => r.conversationId,
    );

  assert.deepEqual((await homeIds()).sort(), ['t1', 't2', 't3', 't4'].map(id));

  // Mark t1 Done -> leaves Record/home and emits Record/changed + state Record.
  const doneReceipt = (await session.call('Thread/act', {
    opId: 'act-done-t1',
    ids: [id('t1')],
    action: { type: 'done' },
  })) as { opId: string };
  rig.clock.advance(STATE_COALESCE_MS);
  assert.ok(!(await homeIds()).includes(id('t1')), 'Done thread is excluded from Record/home');
  assert.ok(
    frames.some(f => f.frame === 'Record/changed' && f.conversationIds.includes(id('t1'))),
    'Done emits Record/changed',
  );
  assert.ok(
    frames.some(f => f.frame === 'state' && 'Record' in f.types),
    'Done marks Record in state frame',
  );

  // Mark t2 Later (undated) and t3 Later (future) -> both leave Record/home.
  frames.length = 0;
  const laterReceipt = (await session.call('Thread/act', {
    opId: 'act-later-t2',
    ids: [id('t2')],
    action: { type: 'later' },
  })) as { opId: string };
  await session.call('Thread/act', {
    opId: 'act-later-t3',
    ids: [id('t3')],
    action: { type: 'later', until: rig.clock.now() + 60_000 },
  });
  rig.clock.advance(STATE_COALESCE_MS);
  assert.deepEqual(await homeIds(), [id('t4')]);
  assert.ok(
    frames.some(f => f.frame === 'state' && 'Record' in f.types),
    'Later marks Record in state frame',
  );

  // Advancing clock past t3's later_until brings t3 Back from Later on Record/home.
  rig.clock.advance(60_000);
  assert.deepEqual((await homeIds()).sort(), [id('t3'), id('t4')]);

  // Clear from Home hides due-Later t3 again.
  await session.call('Thread/act', {
    opId: 'act-clear-t3',
    ids: [id('t3')],
    action: { type: 'clearFromHome' },
  });
  assert.deepEqual(await homeIds(), [id('t4')]);

  // Trash t4 (even after a user correction) -> excluded from Record/home via visibility check.
  await session.call('Record/correct', {
    opId: 'fix-t4',
    conversationId: id('t4'),
    section: 'needsYou',
    treatment: 'full',
  });
  await session.call('Thread/act', {
    opId: 'act-trash-t4',
    ids: [id('t4')],
    action: { type: 'trash' },
  });
  assert.deepEqual(await homeIds(), []);

  // Undo Done on t1 and Undo Later on t2 -> both return to Record/home with Record invalidations.
  frames.length = 0;
  await session.call('Operation/undo', { opId: doneReceipt.opId, undoOpId: 'undo-done-t1' });
  await session.call('Operation/undo', { opId: laterReceipt.opId, undoOpId: 'undo-later-t2' });
  rig.clock.advance(STATE_COALESCE_MS);
  assert.deepEqual((await homeIds()).sort(), [id('t1'), id('t2')]);
  assert.ok(
    frames.some(
      f =>
        f.frame === 'Record/changed' &&
        f.conversationIds.includes(id('t1')) &&
        f.conversationIds.includes(id('t2')),
    ),
    'Undo emits Record/changed for restored conversations',
  );
  assert.ok(
    frames.some(f => f.frame === 'state' && 'Record' in f.types),
    'Undo marks Record in state frame',
  );
});
