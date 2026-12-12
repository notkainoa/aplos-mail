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
import { openStore, type StorePort, type StoreWrite } from '../../src/store';
import type { WorkflowFields } from '../../src/store/port';
import { laneExtensions } from '../../src/index';
import type { MethodContext } from '../../src/methods/types';
import type { RecordWrite } from '../../src/ai/record';
import {
  HOME_QUERIES,
  recordCorrect,
  recordGet,
  recordHome,
  recordUndo,
  type HomeRecord,
} from '../../src/ai/impl/record-api';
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

/** The engine clock's now for record reads: well after every seeded email. */
const NOW = T0 + 10 * 86_400_000;

const ctxOf = (store: StorePort, scopes = ['read', 'triage']) =>
  ({
    services: { store, clock: { now: () => NOW } },
    caller: { kind: 'window', scopes },
  }) as unknown as MethodContext;

function workflow(store: StorePort, thread: string, patch: Partial<WorkflowFields>) {
  store.commit({
    opId: `wf:${thread}:${JSON.stringify(patch)}`,
    origin: 'local',
    writes: [{ kind: 'workflow', accountId: ACCOUNT, remoteThreadId: thread, patch }],
  });
}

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

test('Record/get returns the panel record: short version, facts, treatment, job, section, reason, sure', async () => {
  await withStoreAsync(async store => {
    seed(store, [['t1', 'updates']]);
    const out = await recordGet({ conversationId: id('t1') }, ctxOf(store));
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
    await assert.rejects(() => recordGet({ conversationId: id('nope') }, ctxOf(store)), {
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

test('Record/correct fixes one conversation and returns its undo and offers; Record/undo puts it back', async () => {
  await withStoreAsync(async store => {
    seed(store, [['t1', 'updates']]);
    const before = (await recordGet({ conversationId: id('t1') }, ctxOf(store))).record;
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
    const after = (await recordGet({ conversationId: id('t1') }, ctxOf(store))).record;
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
    const back = (await recordGet({ conversationId: id('t1') }, ctxOf(store))).record;
    assert.deepEqual({ ...back, decidedAt: 0 }, { ...before, decidedAt: 0 });
    assert.deepEqual(recordUndo({ opId: 'undo-1', undo: out.undo }, ctxOf(store)), undone);
  });
});

test('an undo after a later correction is a conflict and leaves the later one', async () => {
  await withStoreAsync(async store => {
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
    assert.equal(
      (await recordGet({ conversationId: id('t1') }, ctxOf(store))).record.section,
      'needsYou',
    );
    recordUndo({ opId: 'undo-2', undo: second.undo }, ctxOf(store));
    assert.equal(
      (await recordGet({ conversationId: id('t1') }, ctxOf(store))).record.section,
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

test('a record carries its due date and who set it, and the Later date it came back from', async () => {
  await withStoreAsync(async store => {
    seed(store, [
      ['t1', 'needsYou'],
      ['t2', 'needsYou'],
      ['t3', 'needsYou'],
      ['t4', 'needsYou'],
    ]);
    workflow(store, 't1', { dueDate: '2026-12-08', dueSource: 'user' });
    workflow(store, 't2', { status: 'later', laterUntil: NOW - 60_000 });
    workflow(store, 't3', { status: 'later', laterUntil: NOW + 60_000 });
    workflow(store, 't4', { status: 'later', laterUntil: NOW - 60_000, hiddenFromHome: true });
    const get = async (t: string) =>
      (await recordGet({ conversationId: id(t) }, ctxOf(store))).record as HomeRecord;
    const one = await get('t1');
    parses('Record/get', { record: one });
    assert.deepEqual(one.due, { date: '2026-12-08', source: 'user' });
    assert.equal(one.back, undefined);
    assert.equal((await get('t2')).back, NOW - 60_000);
    assert.equal((await get('t3')).back, undefined, 'its Later date has not come yet');
    assert.equal((await get('t4')).back, undefined, 'you cleared it from Home');
    assert.equal((await get('t2')).due, undefined);
  });
});

async function collectPages(store: StorePort, limit: number): Promise<string[]> {
  const seen: string[] = [];
  let after: string | undefined;
  do {
    const page = await recordHome({ after, limit }, ctxOf(store));
    parses('Record/home', page);
    assert.ok(page.records.length > 0 || after === undefined, 'no empty trailing page');
    seen.push(...page.records.map(r => r.conversationId));
    after = page.next;
  } while (after);
  return seen;
}

test('Needs you lists the soonest due first, undated last, then newest, and pages without gaps', async () => {
  await withStoreAsync(async store => {
    const threads = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    seed(store, [...threads.map(t => [t, 'needsYou'] as [string, string]), ['u1', 'updates']]);
    workflow(store, 'b', { dueDate: '2026-12-10', dueSource: 'ai' });
    workflow(store, 'd', { dueDate: '2026-12-03', dueSource: 'structured' });
    workflow(store, 'f', { dueDate: '2026-12-10', dueSource: 'user' });
    const expected = ['d', 'f', 'b', 'g', 'e', 'c', 'a', 'u1'].map(id);
    const whole = await recordHome({}, ctxOf(store));
    assert.deepEqual(
      whole.records.map(r => r.conversationId),
      expected,
    );
    for (const limit of [1, 2, 3, 4, 7])
      assert.deepEqual(await collectPages(store, limit), expected, `pages of ${limit}`);
  });
});

test('Needs you pages cleanly when all rows are undated, all rows are dated, or a page ends on the last dated row', async () => {
  await withStoreAsync(async store => {
    seed(store, [
      ['u1', 'needsYou'],
      ['u2', 'needsYou'],
      ['u3', 'needsYou'],
      ['u4', 'needsYou'],
    ]);
    const expected = ['u4', 'u3', 'u2', 'u1'].map(id);
    for (const limit of [1, 2, 3, 4])
      assert.deepEqual(await collectPages(store, limit), expected, `all undated, limit ${limit}`);
  });

  await withStoreAsync(async store => {
    seed(store, [
      ['d1', 'needsYou'],
      ['d2', 'needsYou'],
      ['d3', 'needsYou'],
      ['d4', 'needsYou'],
    ]);
    workflow(store, 'd1', { dueDate: '2026-12-04', dueSource: 'user' });
    workflow(store, 'd2', { dueDate: '2026-12-02', dueSource: 'ai' });
    workflow(store, 'd3', { dueDate: '2026-12-03', dueSource: 'structured' });
    workflow(store, 'd4', { dueDate: '2026-12-01', dueSource: 'user' });
    const expected = ['d4', 'd2', 'd3', 'd1'].map(id);
    for (const limit of [1, 2, 3, 4])
      assert.deepEqual(
        await collectPages(store, limit),
        expected,
        `all dated alone, limit ${limit}`,
      );
    seed(store, [
      ['up1', 'updates'],
      ['up2', 'updates'],
    ]);
    const withUpdates = [...expected, id('up2'), id('up1')];
    for (const limit of [1, 2, 3, 4, 5])
      assert.deepEqual(
        await collectPages(store, limit),
        withUpdates,
        `all dated + updates, limit ${limit}`,
      );
  });

  await withStoreAsync(async store => {
    seed(store, [
      ['d1', 'needsYou'],
      ['d2', 'needsYou'],
      ['u1', 'needsYou'],
      ['u2', 'needsYou'],
    ]);
    workflow(store, 'd1', { dueDate: '2026-12-05', dueSource: 'user' });
    workflow(store, 'd2', { dueDate: '2026-12-06', dueSource: 'user' });
    const expected = ['d1', 'd2', 'u2', 'u1'].map(id);
    const page1 = await recordHome({ limit: 2 }, ctxOf(store));
    assert.deepEqual(
      page1.records.map(r => r.conversationId),
      ['d1', 'd2'].map(id),
    );
    assert.ok(page1.next, 'cursor generated on exact last dated row');
    const page2 = await recordHome({ after: page1.next, limit: 2 }, ctxOf(store));
    assert.deepEqual(
      page2.records.map(r => r.conversationId),
      ['u2', 'u1'].map(id),
    );
    assert.equal(page2.next, undefined);
    for (const limit of [1, 2, 3, 4])
      assert.deepEqual(await collectPages(store, limit), expected, `boundary, limit ${limit}`);
  });
});

test('Needs you breaks due_date and last_date ties by thread_id DESC and stays consistent on new mail', async () => {
  await withStoreAsync(async store => {
    // Same internalDate (minute 5) for all 6 threads so last_date ties across both dated and undated.
    const names = ['t1', 't2', 't3', 't4', 't5', 't6'];
    store.commit({
      opId: 'ties-mail',
      origin: 'sync',
      writes: names.map(t => msg(`m-${t}`, t, 5)),
    });
    store.commit({
      opId: 'ties-rec',
      origin: 'system',
      writes: names.map(t => ({
        kind: 'record',
        accountId: ACCOUNT,
        remoteThreadId: t,
        decidedFrom: `m-${t}`,
        job: 'ask',
        section: 'needsYou',
        treatment: 'full',
        why: 'Needs a reply.',
        sure: true,
        decidedBy: 'facts',
      })),
    });
    workflow(store, 't1', { dueDate: '2026-12-10', dueSource: 'user' });
    workflow(store, 't2', { dueDate: '2026-12-10', dueSource: 'ai' });
    workflow(store, 't3', { dueDate: '2026-12-10', dueSource: 'structured' });
    const expected = ['t3', 't2', 't1', 't6', 't5', 't4'].map(id);
    for (const limit of [1, 2, 3, 4])
      assert.deepEqual(await collectPages(store, limit), expected, `ties, limit ${limit}`);

    // An outbound reply raises t1's last_date across threads, thread_workflow and thread_record.
    store.commit({
      opId: 'ties-reply',
      origin: 'sync',
      writes: [
        msg('m-t1-reply', 't1', 20, {
          flags: { seen: true, flagged: false, draft: false, fromMe: true },
        }),
      ],
    });
    const afterReply = ['t1', 't3', 't2', 't6', 't5', 't4'].map(id);
    for (const limit of [1, 2, 3])
      assert.deepEqual(await collectPages(store, limit), afterReply, `after reply, limit ${limit}`);
    const drift = store.read(q =>
      q.get<{ n: number }>(
        `SELECT count(*) AS n FROM threads t
         JOIN thread_workflow w ON w.thread_id = t.id
         JOIN thread_record r ON r.thread_id = t.id
         WHERE w.last_date != t.last_date OR r.last_date != t.last_date`,
      ),
    );
    assert.equal(drift?.n, 0);
  });
});

test('dated conversations in other sections never leak into Needs you, and rows without workflow are excluded from Home while Record/get still reads them', async () => {
  const file = tempDb();
  const store = demoStore(file);
  try {
    seed(store, [
      ['n1', 'needsYou'],
      ['n2', 'needsYou'],
      ['n3', 'needsYou'],
      ['u1', 'updates'],
      ['u2', 'updates'],
    ]);
    workflow(store, 'n1', { dueDate: '2026-12-12', dueSource: 'user' });
    // Earlier due dates in another section must stay in updates (newest first) and keep their due field.
    workflow(store, 'u1', { dueDate: '2026-12-01', dueSource: 'structured' });
    workflow(store, 'u2', { dueDate: '2026-12-05', dueSource: 'ai' });
    // Remove n2's workflow row directly: Record/get still handles LEFT JOIN, while Record/home enforces Home membership.
    const raw = file.open();
    try {
      raw
        .prepare(
          "DELETE FROM thread_workflow WHERE thread_id = (SELECT id FROM threads WHERE remote_id = 'n2')",
        )
        .run();
    } finally {
      raw.close();
    }
    const n2 = (await recordGet({ conversationId: id('n2') }, ctxOf(store))).record as HomeRecord;
    assert.equal(n2.due, undefined);
    assert.equal(n2.back, undefined);
    const expected = ['n1', 'n3', 'u2', 'u1'].map(id);
    for (const limit of [1, 2, 3])
      assert.deepEqual(
        await collectPages(store, limit),
        expected,
        `other sections + no wf, limit ${limit}`,
      );
    const whole = await recordHome({}, ctxOf(store));
    const u1 = whole.records.find(r => r.conversationId === id('u1')) as HomeRecord;
    assert.deepEqual(u1.due, { date: '2026-12-01', source: 'structured' });
  } finally {
    store.close();
    file.cleanup();
  }
});

test('Record/home rejects malformed cursors and still accepts a legacy 3-part cursor', async () => {
  await withStoreAsync(async store => {
    seed(store, [
      ['n1', 'needsYou'],
      ['n2', 'needsYou'],
    ]);
    for (const bad of [
      '',
      'needsYou||',
      'needsYou|1|2|',
      'needsYou|1|2|2026-12-01|extra',
      'needsYou|abc|1|~',
    ]) {
      await assert.rejects(
        () => recordHome({ after: bad }, ctxOf(store)),
        (e: unknown) => e instanceof ContractError && e.type === 'invalid',
        `cursor ${JSON.stringify(bad)}`,
      );
    }
    const first = await recordHome({ limit: 1 }, ctxOf(store));
    assert.ok(first.next);
    const legacy = first.next.split('|').slice(0, 3).join('|');
    const second = await recordHome({ after: legacy, limit: 1 }, ctxOf(store));
    assert.deepEqual(
      second.records.map(r => r.conversationId),
      [id('n1')],
    );
  });
});

test('Record/home dated and undated queries use their indexes with no temporary B-tree before and after ANALYZE', () => {
  const file = tempDb();
  const store = demoStore(file);
  try {
    const batch: [string, string][] = [];
    for (let i = 0; i < 60; i++) batch.push([`t${i}`, i < 40 ? 'needsYou' : 'updates']);
    seed(store, batch);
    for (let i = 0; i < 15; i++)
      workflow(store, `t${i}`, {
        dueDate: `2026-12-${String((i % 10) + 1).padStart(2, '0')}`,
        dueSource: 'user',
      });
    workflow(store, 't45', { dueDate: '2026-12-01', dueSource: 'structured' });

    const raw = file.open();
    try {
      const verify = (phase: string) => {
        const planOf = (sql: string) =>
          raw
            .prepare(`EXPLAIN QUERY PLAN ${sql}`)
            .all()
            .map(r => String(r.detail));
        for (const [name, sql, expectedIndex] of [
          ['datedFirst', HOME_QUERIES.datedFirst, 'thread_workflow_due_home'],
          ['datedNext', HOME_QUERIES.datedNext, 'thread_workflow_due_home'],
          ['undatedFirst', HOME_QUERIES.undatedFirst, 'thread_record_home'],
          ['undatedNext', HOME_QUERIES.undatedNext, 'thread_record_home'],
          ['sectionFirst', HOME_QUERIES.sectionFirst, 'thread_record_home'],
          ['sectionNext', HOME_QUERIES.sectionNext, 'thread_record_home'],
        ] as const) {
          const plan = planOf(sql);
          assert.ok(
            plan.some(d => d.includes(expectedIndex)),
            `${phase} ${name} must use ${expectedIndex}: ${plan.join('; ')}`,
          );
          assert.ok(
            !plan.some(d => d.includes('TEMP B-TREE')),
            `${phase} ${name} must not sort in TEMP B-TREE: ${plan.join('; ')}`,
          );
        }
        assert.ok(
          planOf(HOME_QUERIES.undatedNext).some(d => d.includes('last_date<?')),
          `${phase} undatedNext must seek on last_date`,
        );
        assert.ok(
          planOf(HOME_QUERIES.sectionNext).some(d => d.includes('last_date<?')),
          `${phase} sectionNext must seek on last_date`,
        );
        const datedOpcodes = raw
          .prepare(`EXPLAIN ${HOME_QUERIES.datedNext}`)
          .all()
          .map(r => String(r.opcode));
        assert.ok(datedOpcodes.includes('SeekGE'), `${phase} datedNext must SeekGE on due_date`);
      };
      verify('before ANALYZE');
      raw.exec('ANALYZE');
      verify('after ANALYZE');
    } finally {
      raw.close();
    }
  } finally {
    store.close();
    file.cleanup();
  }
});

test('Record/changed names a conversation whose headers alone changed: read, star and labels', async t => {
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
  const named = (opId: string, write: StoreWrite) => {
    frames.length = 0;
    store.commit({ opId, origin: 'sync', writes: [write] });
    rig.clock.advance(STATE_COALESCE_MS);
    const changed = frames.find(f => f.frame === 'Record/changed');
    return changed?.frame === 'Record/changed'
      ? { conversationIds: changed.conversationIds, accountIds: changed.accountIds }
      : undefined;
  };
  const target = { remoteId: 'm1' };
  const flags = { kind: 'flags', accountId: ACCOUNT, target } as const;
  assert.deepEqual(named('read', { ...flags, seen: true }), {
    conversationIds: [id('t1')],
    accountIds: [],
  });
  assert.deepEqual(named('star', { ...flags, flagged: true }), {
    conversationIds: [id('t1')],
    accountIds: [],
  });
  const labels = { kind: 'placements' as const, accountId: ACCOUNT, target, remove: [] };
  assert.deepEqual(named('label', { ...labels, add: [{ folder: 'Label_1' }] }), {
    conversationIds: [id('t1')],
    accountIds: [],
  });
  assert.equal(
    named('read', { ...flags, seen: true }),
    undefined,
    'a replayed commit names nothing',
  );
});
