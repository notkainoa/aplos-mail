/**
 * Telling the engine what the user did (`Record/learn`, RETHINK Part 1 item 8): Done on unread mail from
 * `api.thread.act`, best effort, and the offers an answer carries. Node, no DOM:
 * `cd apps/desktop && npx tsx --test src/renderer/data/learn.test.ts`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { EngineSession } from '@aplos/contract/client';
import type { Input, Output } from '@aplos/contract';
import type { ThreadRow, ViewSpec } from './contract-shapes';
import { createHarness } from './harness';
import { createDataLayer } from './layer';
import {
  createLearner,
  PENDING_OFFERS_KEY,
  type LearnedOffers,
  type LearnOffer,
  type OfferStorage,
} from './learn';
import { createManualScheduler, createManualTimers } from './scheduler';

const OFFER: LearnOffer = {
  scope: 'kind',
  kind: 'treatment',
  name: 'full-shipping',
  block: JSON.stringify({ match: { kind: 'shipping' }, shape: 'full' }),
};

const answer = (offers: LearnOffer[]): Output<'Record/learn'> =>
  ({ receipt: { opId: 'op', state: 's', undoable: false }, offers }) as never;

const OFFER_TWO: LearnOffer = {
  scope: 'kind',
  kind: 'treatment',
  name: 'line-newsletter',
  block: JSON.stringify({ match: { kind: 'newsletter' }, shape: 'line' }),
};

function memoryStorage(initial: Record<string, string> = {}): OfferStorage & {
  readonly data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
  };
}

function fakeLearner(
  reply: (args: Input<'Record/learn'>) => Promise<Output<'Record/learn'>>,
  storage?: OfferStorage,
) {
  const calls: Input<'Record/learn'>[] = [];
  let minted = 0;
  const learner = createLearner({
    call: args => {
      calls.push(args);
      return reply(args);
    },
    mint: prefix => `${prefix}-${++minted}`,
    storage,
  });
  return { learner, calls };
}

const row = (id: string, unread: boolean) => [id, { id, unread } as ThreadRow] as const;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('a press goes to Record/learn with a fresh opId, and its offers reach every listener', async () => {
  const { learner, calls } = fakeLearner(async () => answer([OFFER]));
  const heard: LearnedOffers[] = [];
  const stop = learner.subscribe(learned => heard.push(learned));
  learner.subscribe(() => {
    throw new Error('a listener’s own throw');
  });
  assert.deepEqual(await learner.learn('t-1', 'seeFull'), [OFFER]);
  assert.deepEqual(calls, [{ opId: 'op-1', conversationId: 't-1', signal: 'seeFull' }]);
  assert.deepEqual(heard, [{ conversationId: 't-1', signal: 'seeFull', offers: [OFFER] }]);
  stop();
  await learner.learn('t-2', 'seeFull');
  assert.equal(heard.length, 1, 'unsubscribed');
});

test('an answer with no offers tells no one', async () => {
  const { learner } = fakeLearner(async () => answer([]));
  const heard: LearnedOffers[] = [];
  learner.subscribe(learned => heard.push(learned));
  assert.deepEqual(await learner.learn('t-1', 'clearedUnread'), []);
  assert.deepEqual(heard, []);
});

test('a failed learn call settles empty and never rejects', async () => {
  const { learner } = fakeLearner(() => Promise.reject(new Error('engine away')));
  assert.deepEqual(await learner.learn('t-1', 'seeFull'), []);
});

test('Done tells each row that was still unread as cleared unread; other actions tell nothing', async () => {
  const { learner, calls } = fakeLearner(async () => answer([]));
  const before = new Map([row('t-unread', true), row('t-read', false), row('t-also', true)]);
  learner.acted({ type: 'later' }, before);
  learner.acted({ type: 'trash' }, before);
  assert.equal(calls.length, 0);
  learner.acted({ type: 'done' }, before);
  await tick();
  assert.deepEqual(
    calls.map(c => [c.conversationId, c.signal]),
    [
      ['t-unread', 'clearedUnread'],
      ['t-also', 'clearedUnread'],
    ],
  );
});

test('offers earned before any listener subscribes are buffered and delivered once a listener connects', async () => {
  const { learner } = fakeLearner(async () => answer([OFFER]));
  assert.deepEqual(await learner.learn('t-3', 'seeFull'), [OFFER]);
  const first: LearnedOffers[] = [];
  const stop = learner.subscribe(learned => first.push(learned));
  await tick();
  assert.deepEqual(first, [{ conversationId: 't-3', signal: 'seeFull', offers: [OFFER] }]);
  stop();
  const second: LearnedOffers[] = [];
  learner.subscribe(learned => second.push(learned));
  await tick();
  assert.deepEqual(second, [], 'delivered offers are drained and not replayed twice');
});

test('unseen offers persist in storage and survive a reconnect until a listener subscribes', async () => {
  const storage = memoryStorage();
  const sessionOne = fakeLearner(async () => answer([OFFER]), storage);
  await sessionOne.learner.learn('t-3', 'seeFull');
  assert.ok(storage.data.has(PENDING_OFFERS_KEY), 'persisted while no listener is mounted');

  // Reconnect with a fresh learner over the same storage; no further Record/learn call is needed.
  const sessionTwo = fakeLearner(async () => answer([]), storage);
  // An immediate mount+unmount (React StrictMode) must not drain and lose the persisted offer.
  const transient: LearnedOffers[] = [];
  const stopTransient = sessionTwo.learner.subscribe(learned => transient.push(learned));
  stopTransient();
  await tick();
  assert.deepEqual(transient, []);
  assert.ok(storage.data.has(PENDING_OFFERS_KEY), 'still persisted after immediate unmount');

  const heard: LearnedOffers[] = [];
  sessionTwo.learner.subscribe(learned => heard.push(learned));
  await tick();
  assert.deepEqual(heard, [{ conversationId: 't-3', signal: 'seeFull', offers: [OFFER] }]);
  assert.equal(storage.data.has(PENDING_OFFERS_KEY), false, 'cleared once delivered');
});

test('an offer is kept queued if a subscriber throws or unsubscribes mid-flush', async () => {
  const storage = memoryStorage();
  let n = 0;
  const { learner } = fakeLearner(async () => answer([++n === 1 ? OFFER : OFFER_TWO]), storage);
  await learner.learn('t-1', 'seeFull');
  await learner.learn('t-2', 'clearedUnread');

  // First listener handles only the first offer and unsubscribes immediately.
  const first: LearnedOffers[] = [];
  const stopFirst = learner.subscribe(learned => {
    first.push(learned);
    stopFirst();
  });
  await tick();
  assert.equal(first.length, 1);
  assert.equal(first[0]!.conversationId, 't-1');

  // Second listener throws on the remaining offer; it stays queued.
  const stopBad = learner.subscribe(() => {
    throw new Error('listener failed');
  });
  await tick();
  stopBad();

  // Third healthy listener still receives the remaining offer cleanly.
  const third: LearnedOffers[] = [];
  learner.subscribe(learned => third.push(learned));
  await tick();
  assert.deepEqual(third, [
    { conversationId: 't-2', signal: 'clearedUnread', offers: [OFFER_TWO] },
  ]);
  assert.equal(storage.data.has(PENDING_OFFERS_KEY), false);
});

const INBOX = { kind: 'mailbox', role: 'inbox' } as const satisfies ViewSpec;
const LOW_BY_SENDER = { kind: 'lowBySender' } as const satisfies ViewSpec;
const LOW_SECTION = { kind: 'homeSection', section: 'low' } as const satisfies ViewSpec;

test('api.thread.act Done on an unread row sends Record/learn, and its failure leaves Done alone', async () => {
  const h = createHarness();
  try {
    const w = h.layer.windows.acquire(INBOX);
    await h.settle();
    const ids = w.rendered()!.ids;
    const rowOf = (id: string) => h.layer.rows.get('Thread', id) as ThreadRow | undefined;
    const unread = ids.find(id => rowOf(id)?.unread);
    const read = ids.find(id => rowOf(id)?.unread === false);
    assert.ok(unread && read, 'the demo inbox has read and unread mail');
    h.clearCalls();
    const { receipt } = h.layer.api.thread.act({ ids: [read], action: { type: 'done' } });
    await receipt;
    await h.settle();
    assert.deepEqual(h.callsOf('Record/learn'), [], 'read mail was not cleared unread');
    const done = h.layer.api.thread.act({ ids: [unread], action: { type: 'done' } });
    await done.receipt;
    await h.settle();
    const learned = h.callsOf('Record/learn').map(c => c.args as Input<'Record/learn'>);
    assert.deepEqual(
      learned.map(a => [a.conversationId, a.signal]),
      [[unread, 'clearedUnread']],
    );
    assert.ok(learned[0]!.opId);
  } finally {
    h.close();
  }
});

test('bulk Done over a multi-page selector learns from unread threads outside the loaded window', async () => {
  const h = createHarness();
  try {
    const accountId = (await h.truth.api.account.get({})).list[0]!.id;
    const deliveredUnread: string[] = [];
    // Push >200 threads into the inbox so the first window (limit 200) does not hold the oldest unread thread.
    const oldest = await h.control.deliverMail({
      accountId,
      fromName: 'Page Two Shop',
      from: 'orders@pagetwo.example',
      subject: 'Your order shipped',
      body: 'Parcel on the way.',
      lane: 'update',
    });
    deliveredUnread.push(oldest.threadId);
    const fillerIds: string[] = [];
    for (let i = 0; i < 205; i++) {
      await h.control.advanceClock({ ms: 1_000 });
      const msg = await h.control.deliverMail({
        accountId,
        fromName: `Sender ${i}`,
        from: `sender-${i}@example.test`,
        subject: `Notice ${i}`,
        body: 'Body.',
        lane: 'update',
      });
      fillerIds.push(msg.threadId);
    }
    // Mark all 205 newer threads read so the unread thread sits strictly past the 200-row loaded window.
    await h.truth.api.thread.act({
      opId: 'mark-filler-read',
      ids: fillerIds,
      action: { type: 'read' },
    });

    const w = h.layer.windows.acquire(INBOX);
    await h.settle();
    const snap = w.snapshot();
    assert.ok(snap.total > snap.ids.length, 'inbox spans more than one window');
    assert.equal(snap.ids.includes(oldest.threadId), false, 'target unread thread is off-page');

    h.clearCalls();
    const done = h.layer.api.thread.act({
      selector: { spec: INBOX, atState: snap.state! },
      action: { type: 'done' },
    });
    await done.receipt;
    await h.settle();

    const learnedIds = h
      .callsOf('Record/learn')
      .map(c => c.args as Input<'Record/learn'>)
      .filter(a => a.signal === 'clearedUnread')
      .map(a => a.conversationId);
    assert.ok(
      learnedIds.includes(oldest.threadId),
      'off-page unread thread in paged Select All must trigger clearedUnread',
    );
  } finally {
    h.close();
  }
});

test('Low importance Mark all sends clearedUnread signals even though only lowBySender is watched', async () => {
  const h = createHarness();
  try {
    const accountId = (await h.truth.api.account.get({})).list[0]!.id;
    const lowUnread = await h.control.deliverMail({
      accountId,
      fromName: 'Weekly Digest',
      from: 'digest@low.example',
      subject: 'Low importance digest',
      body: 'Weekly roundup.',
      lane: 'low',
    });

    // LowSheetHost watches lowBySender, NOT homeSection: low.
    const lowWindow = h.layer.windows.acquire(LOW_BY_SENDER);
    await h.settle();
    const state = lowWindow.snapshot().state!;
    assert.ok(state, 'lowBySender window is live');

    h.clearCalls();
    const done = h.layer.api.thread.act({
      selector: { spec: LOW_SECTION, atState: state },
      action: { type: 'done' },
    });
    await done.receipt;
    await h.settle();

    const learned = h
      .callsOf('Record/learn')
      .map(c => c.args as Input<'Record/learn'>)
      .filter(a => a.signal === 'clearedUnread');
    assert.ok(
      learned.some(a => a.conversationId === lowUnread.threadId),
      'Low importance Mark all must learn from unread Low threads',
    );
  } finally {
    h.close();
  }
});

test('a rejected bulk Done sends zero Record/learn calls even when Record/learn would succeed', async () => {
  const learnCalls: Input<'Record/learn'>[] = [];
  const state = { dbEpoch: 'ep-1', seq: 1 };
  const unreadRow = {
    id: 'a1:t-unread',
    accountId: 'a1',
    rev: 1,
    subject: 'Unread',
    snippet: '',
    fromName: 'Shop',
    participants: [],
    lastDate: 1_000,
    messageCount: 1,
    unreadCount: 1,
    partial: false,
    unread: true,
    flagged: false,
    hasAttachments: false,
    labels: ['a1:INBOX'],
    workflow: { status: 'new', bookmarked: false, hiddenFromHome: false },
    rank: { lane: 'update', importance: 'normal', dueBand: 3, source: 'heuristic' },
  } as unknown as ThreadRow;

  const session: EngineSession = {
    async call(method, args) {
      if (method === 'Session/get')
        return { state, now: 1_000, dbEpoch: state.dbEpoch, capabilities: {} };
      if (method === 'Settings/get')
        return { mail: { doneAction: 'archive', laterAction: 'read' } };
      if (method === 'View/watch')
        return {
          windowId: 'w-1',
          state,
          rowType: 'Thread',
          ids: [unreadRow.id],
          position: 0,
          total: 20_001,
          sections: [],
          held: [],
        };
      if (method === 'Thread/get') return { state, list: [unreadRow], notFound: [] };
      if (method === 'Thread/act')
        throw Object.assign(new Error('Too many conversations at once.'), {
          type: 'tooLarge',
          message: 'Too many conversations at once.',
        });
      if (method === 'Record/learn') {
        learnCalls.push(args as Input<'Record/learn'>);
        return answer([OFFER]);
      }
      return { ok: true };
    },
    subscribe: () => () => undefined,
    close: () => undefined,
  };

  const scheduler = createManualScheduler();
  const timers = createManualTimers(1_000);
  const layer = createDataLayer({ session, scheduler, timers });
  try {
    const w = layer.windows.acquire(INBOX);
    await tick();
    scheduler.flush();
    await tick();
    scheduler.flush();
    assert.deepEqual(w.rendered()?.ids, [unreadRow.id]);

    const done = layer.api.thread.act({
      selector: { spec: INBOX, atState: state },
      action: { type: 'done' },
    });
    await assert.rejects(done.receipt);
    await tick();
    assert.deepEqual(learnCalls, [], 'rejected Done must never trigger Record/learn');
  } finally {
    layer.close();
  }
});

test('Done receipt resolves without waiting for Record/learn', async () => {
  let releaseLearn!: () => void;
  const learnStarted = new Promise<void>(resolve => {
    releaseLearn = resolve;
  });
  let finishLearn!: (value: Output<'Record/learn'>) => void;
  const state = { dbEpoch: 'ep-1', seq: 2 };
  const session: EngineSession = {
    async call(method) {
      if (method === 'Session/get')
        return { state, now: 1_000, dbEpoch: state.dbEpoch, capabilities: {} };
      if (method === 'Settings/get')
        return { mail: { doneAction: 'archive', laterAction: 'read' } };
      if (method === 'Thread/act')
        return { opId: 'op-done', appliedState: state, undoable: true, clearedUnread: ['a1:t-1'] };
      if (method === 'Record/learn') {
        releaseLearn();
        return await new Promise<Output<'Record/learn'>>(resolve => {
          finishLearn = resolve;
        });
      }
      return { ok: true };
    },
    subscribe: () => () => undefined,
    close: () => undefined,
  };
  const layer = createDataLayer({
    session,
    scheduler: createManualScheduler(),
    timers: createManualTimers(1_000),
  });
  try {
    const done = layer.api.thread.act({
      opId: 'op-done',
      ids: ['a1:t-1'],
      action: { type: 'done' },
    });
    const receipt = await done.receipt;
    assert.equal(receipt.opId, 'op-done');
    await learnStarted;
    finishLearn(answer([]));
    await tick();
  } finally {
    layer.close();
  }
});
