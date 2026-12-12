// The first run end to end on the real engine (S6b): a synthetic Gmail account's mail and records in a real store,
// the onboarding steps through the window's flow, the kinds review reading `Record/home` and saving each answer through
// `Blocks/save` into a real block folder, then Settings → Blocks and Undo on the same engine. Invented `.example` mail.
// Run: cd apps/desktop && npx tsx --test tests/ui-onboard/first-run-host.test.ts
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { BlocksSnapshot } from '@aplos/contract';
import { nodeBlockFiles } from '../../src/host/blocks/files';
import { createKindsCalls } from '../../src/renderer/data/kinds-source';
import {
  initialFlow,
  reduceFlow,
  type FlowEvent,
  type FlowState,
} from '../../src/renderer/onboarding/flow';
import { promosWrites, treatmentWrite } from '../../src/renderer/onboarding/kinds/blocks';
import {
  currentKind,
  KINDS_PER_ROUND,
  pickOf,
  reviewReduce,
  startReview,
  type ReviewState,
} from '../../src/renderer/onboarding/kinds/kinds.model';
import { recordKindsPorts } from '../../src/renderer/onboarding/kinds/records';
import type { KindsPorts } from '../../src/renderer/onboarding/kinds/useKindsReview';
import { createLogger } from '../../../../packages/engine/src/diag/log';
import { createEngine, laneExtensions } from '../../../../packages/engine/src/index';
import { openStore } from '../../../../packages/engine/src/store';
import type { RecordWrite } from '../../../../packages/engine/src/ai/record';
import { manualClock } from '../../../../packages/engine/tests/runtime.helpers';
import {
  ACCOUNT,
  T0,
  accountWrite,
  folderWrites,
  msg,
  tempDb,
} from '../../../../packages/engine/tests/store/helpers';

const DAY = 86_400_000;
const NOW = T0 + 30 * DAY;
const MINUTES_PER_DAY = 1_440;

interface Mail {
  readonly kind?: string;
  readonly job: RecordWrite['job'];
  readonly section: string;
  readonly treatment: RecordWrite['treatment'];
  readonly count: number;
  readonly daysAgo?: number;
}

/** The synthetic account's newest mail: volumes chosen so the order is plain. Promos and old mail are left out. */
const MAIL: readonly Mail[] = [
  { kind: 'shipping', job: 'update', section: 'updates', treatment: 'brief', count: 7 },
  { kind: 'bills', job: 'update', section: 'updates', treatment: 'brief', count: 6 },
  { kind: 'sign-in codes', job: 'update', section: 'updates', treatment: 'line', count: 5 },
  { job: 'read', section: 'newsletters', treatment: 'full', count: 4 },
  { kind: 'receipts', job: 'record', section: 'records', treatment: 'hidden', count: 3 },
  { kind: 'travel', job: 'update', section: 'updates', treatment: 'brief', count: 2 },
  { kind: 'promo', job: 'other', section: 'everythingElse', treatment: 'hidden', count: 9 },
  { job: 'other', section: 'everythingElse', treatment: 'hidden', count: 8 },
  { kind: 'parking', job: 'update', section: 'updates', treatment: 'line', count: 12, daysAgo: 20 },
];

function seed(store: ReturnType<typeof openStore>) {
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  let n = 0;
  const messages = [];
  const records: RecordWrite[] = [];
  for (const mail of MAIL) {
    for (let i = 0; i < mail.count; i += 1) {
      n += 1;
      const thread = `t${n}`;
      const minutes = (30 - (mail.daysAgo ?? 1)) * MINUTES_PER_DAY + n;
      messages.push(msg(`m${n}`, thread, minutes));
      records.push({
        kind: 'record',
        accountId: ACCOUNT,
        remoteThreadId: thread,
        decidedFrom: `m${n}`,
        job: mail.job,
        ...(mail.kind ? { mailKind: mail.kind } : {}),
        section: mail.section,
        treatment: mail.treatment,
        ...(mail.treatment === 'brief'
          ? { facts: [{ name: 'arrival date', value: 'Thursday' }] }
          : {}),
        why: 'Plain facts: an automated sender.',
        sure: true,
        decidedBy: 'facts',
      });
    }
  }
  store.commit({ opId: 'mail', origin: 'sync', writes: messages });
  store.commit({ opId: 'records', origin: 'system', writes: records });
}

/** The real engine over a real store and block folder, the way the app composes it, with the synthetic mail in. */
async function firstRunEngine(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'aplos-first-run-'));
  const file = tempDb();
  const store = openStore(file.open(), { now: () => NOW, extensions: laneExtensions() });
  seed(store);
  const clock = manualClock(NOW);
  const log = createLogger({ sink: { write: () => undefined }, salt: 'first-run', clock });
  const engine = await createEngine({
    store,
    clock,
    log,
    ports: { blockFiles: { user: nodeBlockFiles(root) } },
  });
  t.after(async () => {
    await engine.close();
    store.close();
    file.cleanup();
    await rm(root, { recursive: true, force: true });
  });
  const session = engine.connect();
  const call = <T>(method: string, args: unknown) =>
    session.call(method as never, args as never) as Promise<T>;
  const client = { call: session.call.bind(session) } as Parameters<typeof createKindsCalls>[0];
  return { root, call, ports: recordKindsPorts(createKindsCalls(client)) };
}

function step(state: FlowState, ...events: FlowEvent[]) {
  let next = state;
  const effects = [];
  for (const event of events) {
    const result = reduceFlow(next, event);
    next = result.state;
    effects.push(...result.effects);
  }
  return { state: next, effects };
}

/** Welcome → Gmail → AI (skipped: sorting works without a key) → first look → keys → first sync. */
function throughSetup() {
  const connected = step(
    initialFlow(),
    { type: 'next' },
    { type: 'connectStarted', connectId: 'c1' },
    { type: 'connectResolved', connectId: 'c1', outcome: 'connected', accountId: ACCOUNT },
  );
  return step(
    connected.state,
    { type: 'next' },
    { type: 'next' },
    { type: 'next' },
    { type: 'next' },
    { type: 'next' },
  );
}

/** What the screen does on Return: apply the key at once, then save the kind's pick behind it. */
async function keep(state: ReviewState, ports: KindsPorts) {
  const kind = currentKind(state)!;
  const result = await ports.writer.write(
    treatmentWrite(kind.match, pickOf(state, kind), kind.facts),
  );
  return { state: reviewReduce(state, { type: 'keep' }), result };
}

const entry = (snapshot: BlocksSnapshot, kind: string, name: string) =>
  snapshot.blocks.find(b => b.kind === kind && b.name === name);

test('the first run: setup, the five biggest kinds from real records, promos, each answer a block you can undo', async t => {
  const { root, call, ports } = await firstRunEngine(t);
  const setup = throughSetup();
  assert.equal(setup.state.step, 'firstSync');
  assert.deepEqual(setup.effects, []);

  const kinds = await ports.load(NOW);
  assert.ok(kinds);
  assert.deepEqual(
    kinds.map(k => `${k.label} ${k.count}`),
    ['Shipping 7', 'Bills 6', 'Sign in codes 5', 'Newsletters 4', 'Receipts 3', 'Travel 2'],
    'newest two weeks, most mail first; promos, Everything else and old mail left out',
  );
  assert.equal(
    kinds[0]!.example.subject,
    'Subject t7',
    'a real example: the newest shipping email',
  );

  let review = startReview(kinds);
  const kept = [];
  for (let i = 0; i < KINDS_PER_ROUND; i += 1) {
    if (i === 1) review = reviewReduce(review, { type: 'change' });
    const answer = await keep(review, ports);
    assert.equal(answer.result.ok, true);
    kept.push(answer.result);
    review = answer.state;
  }
  assert.equal(review.phase, 'promos', 'five kinds, then the promos question');

  // Until it is answered promos sit in Everything else: no promos block yet.
  assert.equal(entry(await call('Blocks/read', {}), 'section', 'promos'), undefined);
  for (const write of promosWrites(false, ports.order?.() ?? []))
    assert.equal((await ports.writer.write(write)).ok, true);
  const opened = step(setup.state, { type: 'open' });
  assert.deepEqual(opened.effects, [{ type: 'setupEnd', reason: 'finished' }, { type: 'handoff' }]);

  const snapshot = await call<BlocksSnapshot>('Blocks/read', {});
  for (const name of ['shipping', 'bills', 'signInCodes', 'newsletters'])
    assert.equal(
      entry(snapshot, 'treatment', name)?.origin,
      'edited',
      `${name}: your copy of ours`,
    );
  assert.equal(
    entry(snapshot, 'treatment', 'receipts')?.origin,
    'yours',
    'a kind we ship no file for',
  );
  assert.equal(entry(snapshot, 'treatment', 'promos')?.origin, 'yours');
  assert.equal(
    entry(snapshot, 'treatment', 'travel')?.origin,
    'ours',
    'the sixth kind waits for More',
  );
  assert.deepEqual(snapshot.broken, []);
  const bills = JSON.parse(await readFile(join(root, 'treatments/bills.json'), 'utf8'));
  assert.equal(bills.shape, 'full', 'Change picked the next treatment');
  assert.deepEqual(bills.match, { kind: 'bills' });

  const ref = { kind: 'treatment', name: 'shipping' };
  const { versions } = await call<{ versions: { id: string }[] }>('Blocks/history', { ref });
  assert.ok(versions.length > 0, 'the answer has history in Settings → Blocks');
  const undone = await call<{ ok: boolean }>('Blocks/restore', {
    ref,
    versionId: kept[0]!.ok ? kept[0]!.kept : '',
  });
  assert.equal(undone.ok, true);
  assert.equal(entry(await call('Blocks/read', {}), 'treatment', 'shipping')?.origin, 'ours');
});

test('Show promos is a Promos section of yours, shown, ahead of Everything else in Home', async t => {
  const { root, call, ports } = await firstRunEngine(t);
  assert.ok(await ports.load(NOW));
  for (const write of promosWrites(true, ports.order?.() ?? []))
    assert.equal((await ports.writer.write(write)).ok, true);
  const snapshot = await call<BlocksSnapshot>('Blocks/read', {});
  assert.deepEqual(snapshot.broken, []);
  const promos = entry(snapshot, 'section', 'promos');
  assert.equal(promos?.origin, 'yours');
  assert.equal(promos?.title, 'Promos');
  assert.equal(entry(snapshot, 'treatment', 'promos')?.origin, 'yours');
  const home = JSON.parse(await readFile(join(root, 'home.json'), 'utf8')) as {
    sections: string[];
  };
  const at = (name: string) => home.sections.indexOf(name);
  assert.ok(at('promos') >= 0 && at('promos') < at('everythingElse'), home.sections.join(', '));
  assert.deepEqual(home.sections.slice(0, 4), ['needsYou', 'updates', 'newPeople', 'waitingOn']);
});

test('Esc on the first sync skips the review: our defaults stay, promos stay hidden, Aplos opens', async t => {
  const { call, ports } = await firstRunEngine(t);
  const setup = throughSetup();
  assert.ok(await ports.load(NOW));
  const skipped = step(setup.state, { type: 'esc' });
  assert.deepEqual(skipped.effects, [
    { type: 'setupEnd', reason: 'finished' },
    { type: 'handoff' },
  ]);
  const snapshot = await call<BlocksSnapshot>('Blocks/read', {});
  assert.ok(
    snapshot.blocks.every(b => b.origin === 'ours'),
    'nothing of yours was written',
  );
  assert.equal(entry(snapshot, 'section', 'promos'), undefined);
});
