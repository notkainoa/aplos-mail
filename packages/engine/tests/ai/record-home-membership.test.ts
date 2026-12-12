import test from 'node:test';
import assert from 'node:assert/strict';
import type { Output } from '@aplos/contract';
import { STATE_COALESCE_MS, laneExtensions } from '../../src/index';
import { HOME_QUERIES } from '../../src/ai/impl/record-api';
import type { RecordWrite } from '../../src/ai/record';
import { openStore, type StorePort } from '../../src/store';
import { framesOf, testEngine } from '../runtime.helpers';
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

const id = (thread: string) => `${ACCOUNT}:${thread}`;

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
    model: 'openai/gpt-oss-20b',
  }));
  store.commit({ opId: `records:${threads[0]![0]}`, origin: 'system', writes });
}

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

  // Mark unread t1 Done -> leaves Record/home and emits Record/changed with accountId so HomeFeed re-reads.
  const doneReceipt = (await session.call('Thread/act', {
    opId: 'act-done-t1',
    ids: [id('t1')],
    action: { type: 'done' },
  })) as { opId: string };
  rig.clock.advance(STATE_COALESCE_MS);
  assert.ok(!(await homeIds()).includes(id('t1')), 'Done thread is excluded from Record/home');
  assert.ok(
    frames.some(
      f =>
        f.frame === 'Record/changed' &&
        f.conversationIds.includes(id('t1')) &&
        f.accountIds.includes(ACCOUNT),
    ),
    'Done emits Record/changed naming conversation and account for HomeFeed',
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

  // Trash t4 (even after a user correction) -> excluded from Record/home via visibility check, naming accountId.
  await session.call('Record/correct', {
    opId: 'fix-t4',
    conversationId: id('t4'),
    section: 'needsYou',
    treatment: 'full',
  });
  rig.clock.advance(STATE_COALESCE_MS);
  frames.length = 0;
  await session.call('Thread/act', {
    opId: 'act-trash-t4',
    ids: [id('t4')],
    action: { type: 'trash' },
  });
  rig.clock.advance(STATE_COALESCE_MS);
  assert.deepEqual(await homeIds(), []);
  assert.ok(
    frames.some(f => f.frame === 'Record/changed' && f.accountIds.includes(ACCOUNT)),
    'Trash emits Record/changed naming account so HomeFeed re-reads',
  );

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

test('workflow-only Record/changed preserves full colon-containing account IDs', async t => {
  const colonAcct = 'google:me@studio.example';
  const file = tempDb();
  let tick = 0;
  const store = openStore(file.open(), {
    now: () => T0 + ++tick * 1000,
    extensions: laneExtensions(),
  });
  store.commit({
    opId: 'setup-colon',
    origin: 'sync',
    writes: [
      { ...accountWrite, id: colonAcct },
      ...folderWrites.map(f => ({ ...f, accountId: colonAcct })),
    ],
  });
  const rig = await testEngine({ store });
  t.after(async () => {
    await rig.cleanup();
    file.cleanup();
  });
  const session = rig.engine.connect();
  const frames = framesOf(session);
  store.commit({
    opId: 'mail-colon',
    origin: 'sync',
    writes: [
      {
        ...msg('m-c1', 'tc1', 1),
        accountId: colonAcct,
        flags: { seen: true, flagged: false, draft: false, fromMe: false },
      },
    ],
  });
  store.commit({
    opId: 'rec-colon',
    origin: 'system',
    writes: [
      {
        kind: 'record',
        accountId: colonAcct,
        remoteThreadId: 'tc1',
        decidedFrom: 'm-c1',
        job: 'ask',
        section: 'needsYou',
        treatment: 'full',
        why: 'Needs reply.',
        sure: true,
        decidedBy: 'facts',
      },
    ],
  });
  rig.clock.advance(STATE_COALESCE_MS);
  frames.length = 0;

  await session.call('Thread/act', {
    opId: 'act-later-colon',
    ids: [`${colonAcct}:tc1`],
    action: { type: 'later' },
  });
  rig.clock.advance(STATE_COALESCE_MS);
  const changed = frames.find(f => f.frame === 'Record/changed');
  assert.ok(changed?.frame === 'Record/changed', 'Later emits Record/changed');
  assert.deepEqual(changed.accountIds, [colonAcct]);
});

test('Record/home({ limit: 1 }) reports SQL counts; scope "all" keeps Done/Later in sidebar views while excluding Trash', async t => {
  const file = tempDb();
  const rig = await testEngine({ store: demoStore(file) });
  t.after(async () => {
    await rig.cleanup();
    file.cleanup();
  });
  const session = rig.engine.connect();
  const store = rig.engine.services.store;
  seed(store, [
    ['n1', 'needsYou'],
    ['n2', 'needsYou'],
    ['news1', 'newsletters'],
    ['rec1', 'records'],
    ['other1', 'everythingElse'],
    ['other2', 'everythingElse'],
    ['other3', 'everythingElse'],
  ]);
  // Mark one needsYou as hidden treatment so it never inflates the Home badge count.
  store.commit({
    opId: 'hide-n2',
    origin: 'system',
    writes: [
      {
        kind: 'record',
        accountId: ACCOUNT,
        remoteThreadId: 'n2',
        decidedFrom: 'm-n2',
        job: 'ask',
        section: 'needsYou',
        treatment: 'hidden',
        why: 'Hidden rule.',
        sure: true,
        decidedBy: 'facts',
      },
    ],
  });

  const initial = (await session.call('Record/home', { limit: 1 })) as Output<'Record/home'>;
  assert.equal(initial.records.length, 1);
  assert.deepEqual(initial.counts, { needsYou: 1, everythingElse: 3 });

  // Archive (Done) rec1, news1, other3 (remains unread), and n1; Later other1 (marks read); Trash other2.
  await session.call('Thread/act', {
    opId: 'done-filed',
    ids: [id('rec1'), id('news1'), id('other3'), id('n1')],
    action: { type: 'done' },
  });
  await session.call('Thread/act', {
    opId: 'later-other1',
    ids: [id('other1')],
    action: { type: 'later', until: rig.clock.now() + 60_000 },
  });
  await session.call('Thread/act', {
    opId: 'trash-other2',
    ids: [id('other2')],
    action: { type: 'trash' },
  });

  // Home badge drops to 0 immediately; unread everythingElse counts filed-unread other3 (excluding read other1 & trashed other2).
  const afterTriage = (await session.call('Record/home', { limit: 1 })) as Output<'Record/home'>;
  assert.deepEqual(afterTriage.counts, { needsYou: 0, everythingElse: 1 });

  // Default scope: 'home' hides Done/Later items.
  const homeRecords = (await session.call('Record/home', {
    section: 'records',
  })) as Output<'Record/home'>;
  assert.deepEqual(homeRecords.records, []);

  // scope: 'all' keeps filed/Done/Later records in Newsletters, Receipts and records, and Everything else,
  // while still excluding Trash.
  const allRecords = (await session.call('Record/home', {
    scope: 'all',
    section: 'records',
    accountId: ACCOUNT,
  })) as Output<'Record/home'>;
  assert.deepEqual(
    allRecords.records.map(r => r.conversationId),
    [id('rec1')],
  );
  const allNews = (await session.call('Record/home', {
    scope: 'all',
    section: 'newsletters',
  })) as Output<'Record/home'>;
  assert.deepEqual(
    allNews.records.map(r => r.conversationId),
    [id('news1')],
  );
  const allOther = (await session.call('Record/home', {
    scope: 'all',
    section: 'everythingElse',
  })) as Output<'Record/home'>;
  assert.deepEqual(
    allOther.records.map(r => r.conversationId).sort(),
    [id('other1'), id('other3')].sort(),
    'Done and Later stay visible in Everything else while Trash is excluded',
  );
});

test('Record/home scope=all queries use thread_record_home without TEMP B-TREE', () => {
  const file = tempDb();
  const store = demoStore(file);
  try {
    const raw = file.open();
    try {
      const verify = (phase: string) => {
        const planOf = (sql: string) =>
          raw
            .prepare(`EXPLAIN QUERY PLAN ${sql}`)
            .all()
            .map(r => String(r.detail));
        for (const [name, sql] of [
          ['allFirst', HOME_QUERIES.allFirst],
          ['allNext', HOME_QUERIES.allNext],
        ] as const) {
          const plan = planOf(sql);
          assert.ok(
            plan.some(d => d.includes('thread_record_home')),
            `${phase} ${name} must use thread_record_home: ${plan.join('; ')}`,
          );
          assert.ok(
            !plan.some(d => d.includes('TEMP B-TREE')),
            `${phase} ${name} must not sort in TEMP B-TREE: ${plan.join('; ')}`,
          );
        }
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

test('Record/home includes self-sent Inbox reminders and excludes Gmail-archived non-Inbox threads', async t => {
  const file = tempDb();
  const rig = await testEngine({ store: demoStore(file) });
  t.after(async () => {
    await rig.cleanup();
    file.cleanup();
  });
  const session = rig.engine.connect();
  const store = rig.engine.services.store;
  store.commit({
    opId: 'home-edge-cases',
    origin: 'sync',
    writes: [
      msg('m-inbox', 't-inbox', 1),
      msg('m-archived', 't-archived', 2, { folders: [] }),
      msg('m-self', 't-self', 3, {
        from: { address: 'owner@mail.example', name: 'Owner' },
        to: [{ address: 'owner@mail.example' }],
        subject: 'Reminder link',
        snippet: 'Register at https://events.example/register',
        flags: { seen: true, flagged: false, draft: false, fromMe: true },
        folders: [{ folder: 'INBOX' }],
      }),
    ],
  });
  const home = (await session.call('Record/home', {})) as Output<'Record/home'>;
  const ids = home.records.map(r => r.conversationId).sort();
  assert.deepEqual(ids, [id('t-inbox'), id('t-self')].sort());
  const selfRec = home.records.find(r => r.conversationId === id('t-self'));
  assert.equal(selfRec?.section, 'updates');

  // An archived (non-Inbox) thread where the owner replied last must not leak onto Home,
  // and a background Record write for it emits an account-level mark so HomeFeed won't splice it in.
  store.commit({
    opId: 'archived-replied',
    origin: 'sync',
    writes: [
      msg('m-ar1', 't-ar', 4, { folders: [] }),
      msg('m-ar2', 't-ar', 5, {
        from: { address: 'owner@mail.example', name: 'Owner' },
        to: [{ address: 'sender-m-ar1@mail.example' }],
        flags: { seen: true, flagged: false, draft: false, fromMe: true },
        folders: [],
      }),
    ],
  });
  rig.clock.advance(STATE_COALESCE_MS);
  const frames = framesOf(session);
  store.commit({
    opId: 'archived-ai-record',
    origin: 'system',
    writes: [
      {
        kind: 'record',
        accountId: ACCOUNT,
        remoteThreadId: 't-ar',
        decidedFrom: 'm-ar1',
        job: 'ask',
        section: 'waitingOn',
        treatment: 'line',
        short: 'Replied already.',
        why: 'Owner sent last reply.',
        confidence: 0.9,
        sure: true,
        decidedBy: 'decisions',
        model: 'openai/gpt-oss-20b',
      },
    ],
  });
  rig.clock.advance(STATE_COALESCE_MS);
  const after = (await session.call('Record/home', {})) as Output<'Record/home'>;
  assert.ok(
    !after.records.some(r => r.conversationId === id('t-ar')),
    'Gmail-archived replied thread stays off Home',
  );
  assert.ok(
    frames.some(f => f.frame === 'Record/changed' && f.accountIds.includes(ACCOUNT)),
    'off-Home record write emits account mark so HomeFeed re-reads instead of splicing',
  );
});
