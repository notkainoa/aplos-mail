/**
 * The sidebar's record store (RETHINK Part 2): read whole from `Record/home`, read again once per burst of `Record`
 * changes, and filtered per section and scope. Run: `cd apps/desktop && npx tsx --test src/renderer/data/records.test.ts`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import {
  createRecordCountsStore,
  createRecordStore,
  readAllRecords,
  recordCounts,
  sectionRecords,
  type RecordCalls,
  type RecordHomeArgs,
  type RecordPage,
} from './records';

let seq = 0;

function rec(
  section: string,
  patch: Partial<PanelRecord['headers']> & {
    accountId?: string;
    treatment?: PanelRecord['treatment'];
  } = {},
): PanelRecord {
  seq += 1;
  const accountId = patch.accountId ?? 'acct-a';
  return {
    conversationId: `${accountId}:t${seq}`,
    accountId,
    decidedFrom: `m${seq}`,
    job: 'read',
    kind: 'newsletter',
    section,
    treatment: patch.treatment ?? 'line',
    why: 'Synthetic.',
    sure: true,
    decidedBy: 'rule',
    decidedAt: 1,
    headers: {
      from: patch.from ?? { name: 'Sender', address: 'sender@news.example' },
      subject: patch.subject ?? `Subject ${seq}`,
      date: patch.date ?? seq * 1000,
      unread: patch.unread ?? false,
      messageCount: 1,
    },
  } as PanelRecord;
}

function fakeCalls(pages: RecordPage[][]) {
  let read = 0;
  const listeners = new Set<() => void>();
  const calls: RecordCalls = {
    home: async ({ after }) => {
      const run = pages[Math.min(read, pages.length - 1)]!;
      const index = after === undefined ? 0 : Number(after);
      if (index === run.length - 1) read += 1;
      return run[index]!;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { calls, change: () => listeners.forEach(l => l()), listeners, reads: () => read };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 5));

test('readAllRecords follows next until the last page and keeps a conversation once', async () => {
  const a = rec('needsYou');
  const b = rec('newsletters');
  const { calls } = fakeCalls([[{ records: [a], next: '1' }, { records: [a, b] }]]);
  const all = await readAllRecords(calls);
  assert.deepEqual(
    all.map(r => r.conversationId),
    [a.conversationId, b.conversationId],
  );
});

test('the store reads on the first listener, again once per burst of Record changes, and stops with the last', async () => {
  const first = rec('newsletters');
  const second = rec('newsletters');
  const fake = fakeCalls([[{ records: [first] }], [{ records: [first, second] }]]);
  const store = createRecordStore(fake.calls, 1);
  assert.equal(store.get().status, 'loading');
  let heard = 0;
  const stop = store.subscribe(() => {
    heard += 1;
  });
  await tick();
  assert.equal(store.get().status, 'ready');
  assert.equal(store.get().records.length, 1);
  fake.change();
  fake.change();
  fake.change();
  await tick();
  assert.equal(fake.reads(), 2, 'three changes in a burst read once');
  assert.equal(store.get().records.length, 2);
  assert.ok(heard >= 2);
  stop();
  assert.equal(fake.listeners.size, 0, 'the last listener leaving stops hearing Record changes');
});

test('a failed first read says failed, and a view opened again reads once more', async () => {
  let fail = true;
  const good = rec('records');
  const store = createRecordStore(
    {
      home: async () => {
        if (fail) throw new Error('engine away');
        return { records: [good] };
      },
      subscribe: () => () => undefined,
    },
    1,
  );
  const keep = store.subscribe(() => undefined);
  await tick();
  assert.equal(store.get().status, 'failed');
  fail = false;
  const again = store.subscribe(() => undefined);
  await tick();
  assert.equal(store.get().status, 'ready');
  assert.equal(store.get().records[0]?.conversationId, good.conversationId);
  keep();
  again();
});

test('sectionRecords: one section, in the scope, newest first', () => {
  const old = rec('newsletters', { date: 10 });
  const fresh = rec('newsletters', { date: 30 });
  const other = rec('newsletters', { date: 20, accountId: 'acct-b' });
  const elsewhere = rec('records', { date: 40 });
  const all = [old, fresh, other, elsewhere];
  assert.deepEqual(
    sectionRecords(all, 'newsletters').map(r => r.conversationId),
    [fresh.conversationId, other.conversationId, old.conversationId],
  );
  assert.deepEqual(
    sectionRecords(all, 'newsletters', 'acct-b').map(r => r.conversationId),
    [other.conversationId],
  );
});

test('recordCounts: Needs you as Home shows it, Everything else unread, per scope', () => {
  const records = [
    rec('needsYou'),
    rec('needsYou', { accountId: 'acct-b' }),
    rec('needsYou', { treatment: 'hidden' }),
    rec('updates'),
    rec('everythingElse', { unread: true }),
    rec('everythingElse', { unread: false }),
  ];
  assert.deepEqual(recordCounts(records), { needsYou: 2, everythingElse: 1 });
  assert.deepEqual(recordCounts(records, 'acct-b'), { needsYou: 1, everythingElse: 0 });
});

test('createRecordCountsStore reads Record/home({ limit: 1 }) once per burst with zero pagination', async () => {
  const seenArgs: RecordHomeArgs[] = [];
  const listeners = new Set<() => void>();
  let needsYou = 4;
  const store = createRecordCountsStore(
    {
      home: async args => {
        seenArgs.push(args);
        return {
          records: [rec('needsYou')],
          next: 'more-pages-that-must-not-be-fetched',
          counts: { needsYou, everythingElse: 2 },
        };
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    'acct-a',
    1,
  );
  const stop = store.subscribe(() => undefined);
  await tick();
  assert.deepEqual(store.get(), { needsYou: 4, everythingElse: 2 });
  assert.deepEqual(seenArgs, [{ limit: 1, accountId: 'acct-a' }]);

  needsYou = 3;
  listeners.forEach(l => l());
  listeners.forEach(l => l());
  listeners.forEach(l => l());
  await tick();
  assert.deepEqual(store.get(), { needsYou: 3, everythingElse: 2 });
  assert.equal(seenArgs.length, 2, 'a burst reads limit: 1 once without following next');
  stop();
});

test('createRecordStore generation guard prevents overlapping drain loops and stale publishes across unsubscribe/resubscribe', async () => {
  const stale = rec('records');
  const fresh = rec('records');
  const afterChange = rec('records');
  let active = 0;
  let maxActive = 0;
  let callIndex = 0;
  const resolvers: Array<() => void> = [];
  const listeners = new Set<() => void>();

  const store = createRecordStore(
    {
      home: async () => {
        callIndex += 1;
        const n = callIndex;
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          if (n === 1) {
            await new Promise<void>(resolve => resolvers.push(resolve));
            return { records: [stale] };
          }
          if (n === 2) return { records: [fresh] };
          return { records: [afterChange] };
        } finally {
          active -= 1;
        }
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    1,
    { scope: 'all', section: 'records' },
  );

  const published: string[][] = [];
  const unsub1 = store.subscribe(() => {
    published.push(store.get().records.map(r => r.conversationId));
  });
  // Unsubscribe and immediately resubscribe while call 1 is still in flight.
  unsub1();
  const unsub2 = store.subscribe(() => {
    published.push(store.get().records.map(r => r.conversationId));
  });
  assert.equal(
    callIndex,
    1,
    'resubscribing while reading must not start a second overlapping drain',
  );

  resolvers[0]!();
  await tick();
  assert.equal(maxActive, 1, 'drain loops never overlap');
  assert.deepEqual(
    store.get().records.map(r => r.conversationId),
    [fresh.conversationId],
    'fresh response wins after stale generation is discarded',
  );
  assert.ok(
    !published.some(ids => ids.includes(stale.conversationId)),
    'stale records from the superseded generation are never published',
  );

  // A later change still triggers a read (proving reading was not stuck true or cleared early).
  listeners.forEach(l => l());
  await tick();
  assert.deepEqual(
    store.get().records.map(r => r.conversationId),
    [afterChange.conversationId],
  );
  unsub2();
});
