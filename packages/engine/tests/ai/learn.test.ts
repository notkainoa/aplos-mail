import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getMethod, type EngineMethodName, type Input, type Output } from '@aplos/contract';
import { nodeBlockFiles } from '../../../../apps/desktop/src/host/blocks/files';
import { createLogger } from '../../src/diag/log';
import { createEngine, laneExtensions } from '../../src/index';
import { openStore, type StorePort } from '../../src/store';
import type { MethodContext } from '../../src/methods/types';
import type { RecordWrite } from '../../src/ai/record';
import { recordCorrect } from '../../src/ai/impl/record-api';
import { ASK_AFTER, learn, recordLearn, type LearnSignal } from '../../src/ai/impl/learn';
import { ACCOUNT, T0, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';
import { manualClock, silentDeadlines } from '../runtime.helpers';

type Shape = RecordWrite['treatment'];
interface Mail {
  thread: string;
  kind?: string;
  job?: RecordWrite['job'];
  treatment?: Shape;
  sender?: string;
}

const id = (thread: string) => `${ACCOUNT}:${thread}`;

const ctxOf = (store: StorePort, scopes = ['read', 'triage']) =>
  ({ services: { store }, caller: { kind: 'window', scopes } }) as unknown as MethodContext;

const openDemo = (file: ReturnType<typeof tempDb>) => {
  let tick = 0;
  return openStore(file.open(), { now: () => T0 + ++tick * 1000, extensions: laneExtensions() });
};

/** One email per conversation, and the record a model gave it. */
function seed(store: StorePort, mail: readonly Mail[], opId = `seed:${mail[0]!.thread}`) {
  store.commit({
    opId: `${opId}:mail`,
    origin: 'sync',
    writes: mail.map((m, i) =>
      msg(`m-${m.thread}`, m.thread, i + 1, {
        from: { address: m.sender ?? 'news@shop.example', name: 'Shop' },
      }),
    ),
  });
  const writes: RecordWrite[] = mail.map(m => ({
    kind: 'record',
    accountId: ACCOUNT,
    remoteThreadId: m.thread,
    decidedFrom: `m-${m.thread}`,
    job: m.job ?? 'update',
    mailKind: m.kind === undefined ? 'shipping' : m.kind || null,
    section: 'updates',
    treatment: m.treatment ?? 'brief',
    short: 'Your parcel arrives Thursday.',
    why: 'It tells you when a parcel arrives.',
    confidence: 0.9,
    sure: true,
    decidedBy: 'decisions',
    model: 'model-a',
  }));
  store.commit({ opId: `${opId}:records`, origin: 'system', writes });
}

async function withStore(fn: (store: StorePort) => void | Promise<void>) {
  const file = tempDb();
  const store = openDemo(file);
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  try {
    await fn(store);
  } finally {
    store.close();
    file.cleanup();
  }
}

let op = 0;
const press = (store: StorePort, thread: string, signal: LearnSignal = 'seeFull', aiOn = true) =>
  learn(store, `learn-${++op}`, {
    accountId: ACCOUNT,
    remoteThreadId: thread,
    signal,
    aiOn,
    senderAllowed: true,
  }).offers.map(o => ({ scope: o.scope, ...o.file }));

const tally = (store: StorePort, key: string) =>
  store.read(q => {
    const value = q.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value;
    return value
      ? (JSON.parse(value) as { presses: number; threads: number[]; asked: boolean })
      : undefined;
  });

const FULL_SHIPPING = {
  scope: 'kind',
  kind: 'treatment',
  name: 'full-shipping',
  block: { match: { kind: 'shipping' }, shape: 'full' },
};

test('every "see full" press is counted, and one or two change nothing', async () => {
  await withStore(async store => {
    seed(store, [{ thread: 't1' }, { thread: 't2' }]);
    assert.deepEqual(press(store, 't1'), []);
    assert.deepEqual(press(store, 't1'), [], 'the same email twice is still one');
    assert.deepEqual(press(store, 't2'), []);
    const kept = tally(store, 'learn:seeFull:kind:shipping');
    assert.equal(kept?.presses, 3);
    assert.equal(kept?.threads.length, 2);
    assert.equal(kept?.asked, false);
  });
});

test('the third conversation of a kind asks once to always show it in full', async () => {
  await withStore(async store => {
    seed(store, [{ thread: 't1' }, { thread: 't2' }, { thread: 't3' }, { thread: 't4' }]);
    assert.equal(ASK_AFTER, 3);
    press(store, 't1');
    press(store, 't2');
    assert.deepEqual(press(store, 't3'), [FULL_SHIPPING]);
    assert.deepEqual(press(store, 't4'), [], 'Aplos asks once');
    assert.equal(tally(store, 'learn:seeFull:kind:shipping')?.presses, 4);
  });
});

test('mail from a person is counted per sender, and offered in full by its address', async () => {
  await withStore(async store => {
    const mara = (thread: string) => ({
      thread,
      kind: '',
      job: 'ask' as const,
      sender: 'Mara@School.example',
    });
    seed(store, [mara('p1'), mara('p2'), mara('p3')]);
    press(store, 'p1');
    press(store, 'p2');
    assert.deepEqual(press(store, 'p3'), [
      {
        scope: 'sender',
        kind: 'treatment',
        name: 'full-mara-school-example',
        block: { match: { sender: 'mara@school.example' }, shape: 'full' },
      },
    ]);
  });
});

test('clearing a kind unread three times offers to shorten it to a line, never to hide it', async () => {
  await withStore(async store => {
    const news = (thread: string) => ({ thread, kind: 'newsletter', treatment: 'full' as const });
    seed(store, [news('n1'), news('n2'), news('n3')]);
    press(store, 'n1', 'clearedUnread');
    press(store, 'n2', 'clearedUnread');
    assert.deepEqual(press(store, 'n3', 'clearedUnread'), [
      {
        scope: 'kind',
        kind: 'treatment',
        name: 'line-newsletter',
        block: {
          match: { kind: 'newsletter', job: ['update', 'read', 'record', 'other'] },
          shape: 'line',
        },
      },
    ]);
  });
});

test("a person's mail cleared unread is never offered shorter (wrongly hidden stays 0)", async () => {
  await withStore(async store => {
    const people = ['p1', 'p2', 'p3', 'p4'].map(thread => ({
      thread,
      kind: '',
      job: 'newPerson' as const,
      treatment: 'full' as const,
      sender: 'ines@street.example',
    }));
    seed(store, people);
    for (const p of people) assert.deepEqual(press(store, p.thread, 'clearedUnread'), []);
    const asks = [{ thread: 'a1' }, { thread: 'a2' }, { thread: 'a3' }].map(m => ({
      ...m,
      job: 'ask' as const,
      kind: 'school',
      treatment: 'full' as const,
    }));
    seed(store, asks);
    for (const a of asks) assert.deepEqual(press(store, a.thread, 'clearedUnread'), []);
  });
});

test('with AI off nothing is offered shorter', async () => {
  await withStore(async store => {
    const news = (thread: string) => ({ thread, kind: 'newsletter', treatment: 'full' as const });
    seed(store, [news('n1'), news('n2'), news('n3')]);
    for (const n of ['n1', 'n2', 'n3'])
      assert.deepEqual(press(store, n, 'clearedUnread', false), []);
    assert.equal(tally(store, 'learn:clearedUnread:kind:newsletter')?.presses, 3, 'still counted');
    // Through the contract: a fresh store has background AI off.
    const out = await recordLearn(
      { opId: 'learn-off', conversationId: id('n1'), signal: 'clearedUnread' },
      ctxOf(store),
    );
    assert.ok(getMethod('Record/learn').output.safeParse(out).success);
    assert.deepEqual(out.offers, []);
  });
});

test('corrections win: a conversation you set yourself never counts toward an offer', async () => {
  await withStore(async store => {
    seed(store, [{ thread: 't1' }, { thread: 't2' }, { thread: 't3' }]);
    recordCorrect(
      { opId: 'fix-t3', conversationId: id('t3'), section: 'updates', treatment: 'line' },
      ctxOf(store),
    );
    press(store, 't1');
    press(store, 't2');
    assert.deepEqual(press(store, 't3'), []);
    assert.equal(tally(store, 'learn:seeFull:kind:shipping')?.threads.length, 2);
  });
});

test('a replayed opId counts nothing; an unknown one is notFound; a caller without read gets no sender offer', async () => {
  await withStore(async store => {
    seed(store, [{ thread: 't1' }]);
    const args = { opId: 'learn-once', conversationId: id('t1'), signal: 'seeFull' as const };
    await recordLearn(args, ctxOf(store));
    await recordLearn(args, ctxOf(store));
    assert.equal(tally(store, 'learn:seeFull:kind:shipping')?.presses, 1);
    await assert.rejects(
      recordLearn({ ...args, opId: 'learn-bare', conversationId: id('t-none') }, ctxOf(store)),
      (e: unknown) => (e as { type?: string }).type === 'notFound',
    );
    const mara = (thread: string) => ({
      thread,
      kind: '',
      job: 'ask' as const,
      sender: 'mara@school.example',
    });
    seed(store, [mara('p1'), mara('p2'), mara('p3')]);
    const offers = [];
    for (const [i, t] of ['p1', 'p2', 'p3'].entries()) {
      const out = await recordLearn(
        { opId: `triage-${i}`, conversationId: id(t), signal: 'seeFull' },
        ctxOf(store, ['triage']),
      );
      offers.push(...out.offers);
    }
    assert.deepEqual(offers, []);
    assert.equal(tally(store, 'learn:seeFull:sender:mara@school.example')?.asked, false);
  });
});

test('kinds that differ only in case or width share one tally', async () => {
  await withStore(async store => {
    seed(store, [
      { thread: 'k1', kind: 'Newsletter' },
      { thread: 'k2', kind: 'newsletter ' },
      { thread: 'k3', kind: 'ＮＥＷＳＬＥＴＴＥＲ' },
    ]);
    press(store, 'k1');
    press(store, 'k2');
    assert.deepEqual(press(store, 'k3'), [
      {
        ...FULL_SHIPPING,
        name: 'full-newsletter',
        block: { match: { kind: 'newsletter' }, shape: 'full' },
      },
    ]);
  });
});

test('no line is offered for a kind a block of yours already shows longer', async () => {
  await withStore(async store => {
    const news = (thread: string) => ({ thread, kind: 'newsletter', treatment: 'full' as const });
    seed(store, [news('n1'), news('n2'), news('n3')]);
    const clear = (thread: string) =>
      learn(store, `clear-${thread}`, {
        accountId: ACCOUNT,
        remoteThreadId: thread,
        signal: 'clearedUnread',
        aiOn: true,
        senderAllowed: true,
        longer: new Set(['newsletter']),
      }).offers;
    for (const n of ['n1', 'n2', 'n3']) assert.deepEqual(clear(n), []);
    assert.equal(tally(store, 'learn:clearedUnread:kind:newsletter')?.asked, false);
  });
});

test('a restart keeps the counts', () => {
  const file = tempDb();
  try {
    let store = openDemo(file);
    store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
    seed(store, [{ thread: 't1' }, { thread: 't2' }, { thread: 't3' }]);
    press(store, 't1');
    press(store, 't2');
    store.close();
    store = openDemo(file);
    assert.deepEqual(press(store, 't3'), [FULL_SHIPPING]);
    store.close();
  } finally {
    file.cleanup();
  }
});

/** The engine as the app starts it, with a block folder of yours. */
async function boot(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'aplos-learn-'));
  const file = tempDb();
  const clock = manualClock();
  const store = openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const log = createLogger({ sink: { write: () => undefined }, salt: 's', clock });
  const engine = await createEngine({
    store,
    clock,
    log,
    host: {
      appVersion: '9.9.9',
      device: { id: 'd', name: 'd' },
      resident: true,
      capabilities: { desktop: true },
    },
    ports: { deadlines: silentDeadlines(), blockFiles: { user: nodeBlockFiles(folder) } },
  });
  t.after(async () => {
    await engine.close();
    store.close();
    await rm(folder, { recursive: true, force: true });
    file.cleanup();
  });
  const window = engine.connect();
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    window.call(method, args) as Promise<Output<M>>;
  return { folder, store, call };
}

test('accepting an offer writes your treatment block with history, and Undo takes it away', async t => {
  const { folder, store, call } = await boot(t);
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  seed(store, [{ thread: 't1' }, { thread: 't2' }, { thread: 't3' }]);
  const offers = [];
  for (const thread of ['t1', 't2', 't3']) {
    const out = await call('Record/learn', {
      opId: `see-${thread}`,
      conversationId: id(thread),
      signal: 'seeFull',
    });
    offers.push(...out.offers);
  }
  assert.equal(offers.length, 1);
  const offer = offers[0]!;
  assert.deepEqual(
    { scope: offer.scope, kind: offer.kind, name: offer.name },
    { scope: 'kind', kind: 'treatment', name: 'full-shipping' },
  );
  const ref = { kind: offer.kind, name: offer.name };
  const saved = await call('Blocks/save', { ref, text: offer.block });
  assert.equal(saved.ok, true);
  const path = join(folder, 'treatments', 'full-shipping.json');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), JSON.parse(offer.block));
  assert.ok(saved.kept, 'the save can be undone');
  const restored = await call('Blocks/restore', { ref, versionId: saved.kept });
  assert.equal(restored.ok, true);
  await assert.rejects(access(path), 'Undo takes the block away');
});
