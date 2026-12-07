/**
 * Telling the engine what the user did (`Record/learn`, RETHINK Part 1 item 8): Done on unread mail from
 * `api.thread.act`, best effort, and the offers an answer carries. Node, no DOM:
 * `cd apps/desktop && npx tsx --test src/renderer/data/learn.test.ts`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Input, Output } from '@aplos/contract';
import type { ThreadRow, ViewSpec } from './contract-shapes';
import { createHarness } from './harness';
import { createLearner, type LearnedOffers, type LearnOffer } from './learn';

const OFFER: LearnOffer = {
  scope: 'kind',
  kind: 'treatment',
  name: 'full-shipping',
  block: JSON.stringify({ match: { kind: 'shipping' }, shape: 'full' }),
};

const answer = (offers: LearnOffer[]): Output<'Record/learn'> =>
  ({ receipt: { opId: 'op', state: 's', undoable: false }, offers }) as never;

function fakeLearner(reply: (args: Input<'Record/learn'>) => Promise<Output<'Record/learn'>>) {
  const calls: Input<'Record/learn'>[] = [];
  let minted = 0;
  const learner = createLearner({
    call: args => {
      calls.push(args);
      return reply(args);
    },
    mint: prefix => `${prefix}-${++minted}`,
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

const INBOX = { kind: 'mailbox', role: 'inbox' } as const satisfies ViewSpec;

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
