import assert from 'node:assert/strict';
import test from 'node:test';
import type { EngineMethodName, Input, Output } from '@aplos/contract';
import { createLogger } from '../../src/diag/log';
import { createEngine, laneExtensions } from '../../src/index';
import { openStore } from '../../src/store';
import { AiCallError, type AiChatRequest, type AiTransport } from '../../src/ai/host';
import { DECIDER_SYSTEM, DEFAULT_DECIDER_CONFIG } from '../../src/ai/decider';
import { localDay } from '../../src/ai/providers';
import type { RecordWrite } from '../../src/ai/record';
import { models, queueDecide } from '../../src/ai/impl/decide-queue';
import { modelCanAnswer } from '../../src/ai/impl/gate';
import { consentKey } from '../../src/ai/consent';
import { defaultSettings } from '../../src/runtime/settings';
import type { BlockFiles } from '../../src/blocks/loader';
import { runJobs } from '../../src/ai/impl/runner';
import { ACCOUNT, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';
import { manualClock, silentDeadlines } from '../runtime.helpers';

/*
 * The decider on new mail (B6b): a sync commit's ingest sentinel queues a `decide` job, the runner batches them
 * through the fake model below, and the answer lands as a record write unless a newer email or a correction got
 * there first. No network.
 */

const ANSWER = {
  id: '1',
  job: 'update',
  confidence: 0.95,
  sure: true,
  kind: 'shipping notices',
  why: 'A shop says the parcel is on its way.',
  short: 'Your parcel is on its way.',
  facts: [],
  topics: [],
};

const isDecider = (req: AiChatRequest) => req.messages[0]?.content === DECIDER_SYSTEM;

function fakeTransport(
  opts: {
    keys?: 'env' | 'none';
    /** Per provider, whether a key is set; overrides `keys`. */
    keyed?: (provider: string) => boolean;
    onDecide?: () => void;
    fail?: AiCallError;
    answer?: Record<string, unknown>;
  } = {},
) {
  const calls: AiChatRequest[] = [];
  const transport: AiTransport = {
    async chat(req) {
      calls.push(req);
      if (isDecider(req)) opts.onDecide?.();
      if (isDecider(req) && opts.fail) throw opts.fail;
      const content = isDecider(req)
        ? JSON.stringify({ results: [opts.answer ?? ANSWER] })
        : '{"summary":"A parcel is on its way.","action":null}';
      return { content, toolCalls: [], usage: { prompt: 40, completion: 20 } };
    },
    transcribe: () => Promise.resolve({ text: 'words' }),
    models: provider => Promise.resolve({ list: [`${provider}-live`], live: true }),
    check: () => Promise.resolve(),
    setKey: () => Promise.resolve('keychain' as const),
    removeKey: () => Promise.resolve('none' as const),
    keySource: provider =>
      opts.keyed ? (opts.keyed(provider) ? 'env' : 'none') : (opts.keys ?? 'env'),
  };
  return { transport, calls, deciderCalls: () => calls.filter(isDecider) };
}

async function world(transport: AiTransport, blockFiles?: { user: BlockFiles }) {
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
    ports: { deadlines: silentDeadlines(), ...(blockFiles ? { blockFiles } : {}) },
  });
  engine.services.ai.useTransport(transport);
  const window = engine.connect();
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    window.call(method, args) as Promise<Output<M>>;
  return { engine, call, clock, services: engine.services };
}

type World = Awaited<ReturnType<typeof world>>;

const shipping = (remoteId: string, minutes: number, thread = 'T-thread') =>
  msg(remoteId, thread, minutes, {
    from: { address: 'pelican@shop.example', name: 'Pelican Shop' },
    subject: 'Your order',
    snippet: 'Your parcel ships with Pelican Post and arrives soon.',
    listUnsubscribe: { urls: ['https://shop.example/unsubscribe'], oneClick: true },
    listAuthenticated: true,
  });

const seedMail = (w: World, opId = 'seed') =>
  w.services.store.commit({
    opId,
    origin: 'sync',
    writes: [{ ...accountWrite, aiAllowed: true }, ...folderWrites, shipping('m1', 5)],
  });

async function consentNow(w: World) {
  await w.call('Settings/set', { opId: 'bg', patch: { ai: { background: true } } });
  const got = await w.call('Consent/get', {});
  await w.call('Consent/grant', {
    scope: 'background',
    version: got.currentVersion ?? got.version,
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
  });
}

const record = (w: World) =>
  w.services.store.read(q =>
    q.get<{ decided_from: string; decided_by: string; model: string | null; job: string }>(
      `SELECT r.decided_from, r.decided_by, r.model, r.job FROM thread_record r
      JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = 'T-thread'`,
    ),
  );

const decideJobs = (w: World) =>
  w.services.store.read(q =>
    q.all<{ key: string; state: string; next_at: number }>(
      "SELECT key, state, next_at FROM jobs WHERE kind = 'decide' ORDER BY id",
    ),
  );

const correction: RecordWrite = {
  kind: 'record',
  accountId: ACCOUNT,
  remoteThreadId: 'T-thread',
  decidedFrom: 'm1',
  job: 'read',
  section: 'newsletters',
  treatment: 'full',
  why: 'You moved it.',
  sure: true,
  decidedBy: 'you',
};

test('new mail gets a model record from the decisions model', async () => {
  const fake = fakeTransport();
  const w = await world(fake.transport);
  await consentNow(w);
  seedMail(w);
  assert.equal(record(w)?.decided_by, 'facts');
  await runJobs(w.services, w.clock.now());
  assert.deepEqual(
    { ...record(w) },
    {
      decided_from: 'm1',
      decided_by: 'decisions',
      model: 'openai/gpt-oss-20b',
      job: 'update',
    },
  );
  assert.equal(fake.deciderCalls().length, 1);
  assert.equal(fake.deciderCalls()[0].toolChoice, 'none');
  assert.deepEqual(
    decideJobs(w).map(j => j.state),
    ['done'],
  );
});

test('a correction made while queued survives the model answer', async () => {
  const ref: { w?: World } = {};
  const fake = fakeTransport({
    onDecide: () =>
      void ref.w!.services.store.commit({ opId: 'fix', origin: 'local', writes: [correction] }),
  });
  const w = (ref.w = await world(fake.transport));
  await consentNow(w);
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 1);
  assert.equal(record(w)?.decided_by, 'you');
  assert.equal(record(w)?.job, 'read');
});

test('a newer email while queued wins: the older answer is dropped and the new email is decided', async () => {
  const ref: { w?: World } = {};
  let first = true;
  const fake = fakeTransport({
    onDecide: () => {
      if (!first) return;
      first = false;
      ref.w!.services.store.commit({ opId: 'm2', origin: 'sync', writes: [shipping('m2', 9)] });
    },
  });
  const w = (ref.w = await world(fake.transport));
  await consentNow(w);
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  assert.equal(record(w)?.decided_from, 'm2');
  assert.equal(record(w)?.decided_by, 'decisions');
  const oldModel = w.services.store.read(q =>
    q.all(
      "SELECT 1 AS one FROM thread_record_history WHERE decided_from = 'm1' AND decided_by = 'decisions'",
    ),
  );
  assert.equal(oldModel.length, 0);
  assert.equal(fake.deciderCalls().length, 2);
});

test('AI off or no key queues nothing and the plain-facts record stands', async () => {
  const off = fakeTransport();
  const w = await world(off.transport);
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  assert.deepEqual(decideJobs(w), []);
  assert.equal(record(w)?.decided_by, 'facts');

  const keyless = fakeTransport({ keys: 'none' });
  const k = await world(keyless.transport);
  await consentNow(k);
  seedMail(k);
  await runJobs(k.services, k.clock.now());
  assert.deepEqual(decideJobs(k), []);
  assert.equal(keyless.deciderCalls().length, 0);
  assert.equal(record(k)?.decided_by, 'facts');
});

async function sortWith(w: World, sorting: { provider: string; model: string }) {
  const cur = (await w.call('Settings/get', {})).ai.features;
  await w.call('Settings/set', {
    opId: `sorting-${sorting.provider}-${sorting.model}`,
    patch: { ai: { features: { ...cur, sorting } } },
  });
}

test("Sorting's default runs the DECISIONS.md pair; any other model does both", () => {
  const { decisions, thinking } = DEFAULT_DECIDER_CONFIG;
  assert.deepEqual(models(decisions), { decisions, thinking });
  for (const other of [
    { provider: 'groq', model: 'openai/gpt-oss-120b' },
    { provider: 'openai', model: 'gpt-5-mini' },
  ])
    assert.deepEqual(models(other), { decisions: other, thinking: other });
});

test('Sorting on another model decides new mail with it', async () => {
  const fake = fakeTransport();
  const w = await world(fake.transport);
  await sortWith(w, { provider: 'openai', model: 'gpt-5-mini' });
  await consentNow(w);
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  assert.equal(record(w)?.decided_by, 'decisions');
  assert.equal(record(w)?.model, 'gpt-5-mini');
  assert.equal(fake.deciderCalls().length, 1);
});

test('Sorting on a provider with no key queues nothing and the plain-facts record stands', async () => {
  const fake = fakeTransport({ keyed: provider => provider !== 'openai' });
  const w = await world(fake.transport);
  await sortWith(w, { provider: 'openai', model: 'gpt-5-mini' });
  await consentNow(w);
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  assert.deepEqual(decideJobs(w), []);
  assert.equal(fake.deciderCalls().length, 0);
  assert.equal(record(w)?.decided_by, 'facts');
});

test('changing Sorting asks for consent again; choosing its default does not', async () => {
  const w = await world(fakeTransport().transport);
  await consentNow(w);
  assert.equal((await w.call('Consent/get', {})).needsReconsent, false);
  await sortWith(w, { provider: 'groq', model: 'openai/gpt-oss-20b' });
  assert.equal((await w.call('Consent/get', {})).needsReconsent, false);
  await sortWith(w, { provider: 'openai', model: 'gpt-5-mini' });
  const drifted = await w.call('Consent/get', {});
  assert.equal(drifted.needsReconsent, true);
  // Consent/grant binds to Sorting's provider/model when the card showed Sorting.
  const granted = await w.call('Consent/grant', {
    scope: 'background',
    version: drifted.currentVersion,
    provider: 'openai',
    model: 'gpt-5-mini',
  });
  assert.equal(granted.granted, true);
  assert.equal(granted.needsReconsent, false);
  assert.equal(granted.provider, 'openai');
  assert.equal(granted.model, 'gpt-5-mini');
});

test("a grant from before Sorting covers it only where mail already went: Summaries' provider, or the pair on Groq", () => {
  const ai = defaultSettings().ai;
  const local = { provider: 'ollama', model: 'llama3.2' };
  const parts = (features: Partial<typeof ai.features>) =>
    consentKey({ ...ai, features: { ...ai.features, ...features } }).split('\u0001');
  assert.equal(parts({ sorting: undefined }).length, 3);
  assert.equal(parts({}).length, 3);
  assert.equal(parts({ summaries: local, sorting: local }).length, 3);
  const moved = parts({ summaries: local, sorting: undefined });
  assert.equal(moved.length, 4);
  assert.ok(moved[3]!.startsWith('groq\u0000openai/gpt-oss-20b'));
});

test("topics wait for a sorter only when Sorting can answer, whatever Summaries' key", async () => {
  const fake = fakeTransport({ keyed: provider => provider === 'openai' });
  const w = await world(fake.transport);
  const cur = (await w.call('Settings/get', {})).ai.features;
  await w.call('Settings/set', {
    opId: 'summaries-openai',
    patch: { ai: { features: { ...cur, summaries: { provider: 'openai', model: 'gpt-5-mini' } } } },
  });
  await consentNow(w);
  assert.equal(modelCanAnswer(w.services), false);
  await sortWith(w, { provider: 'openai', model: 'gpt-5-mini' });
  await consentNow(w);
  assert.equal(modelCanAnswer(w.services), true);
});

test('a spent daily cap stops the queue and leaves the facts record', async () => {
  const fake = fakeTransport();
  const w = await world(fake.transport);
  await w.call('Settings/set', {
    opId: 'cap',
    patch: { ai: { dailyCap: { enabled: true, tokens: 50 } } },
  });
  await consentNow(w);
  seedMail(w);
  queueDecide(w.services, ACCOUNT, 'T-thread');
  w.services.store.commit({
    opId: 'spent',
    origin: 'system',
    writes: [
      {
        kind: 'aiUsage',
        day: localDay(w.clock.now()),
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        lane: 'background',
        requests: 1,
        tokensIn: 60,
      },
    ],
  });
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 0);
  assert.equal(record(w)?.decided_by, 'facts');
  const [job] = decideJobs(w);
  assert.equal(job.state, 'queued');
  assert.ok(job.next_at > w.clock.now());
});

test('replay is idempotent: one job per email, and a replayed sync commit keeps the model record', async () => {
  const fake = fakeTransport();
  const w = await world(fake.transport);
  await consentNow(w);
  seedMail(w);
  queueDecide(w.services, ACCOUNT, 'T-thread');
  queueDecide(w.services, ACCOUNT, 'T-thread');
  assert.equal(decideJobs(w).length, 1);
  await runJobs(w.services, w.clock.now());
  queueDecide(w.services, ACCOUNT, 'T-thread');
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  assert.equal(decideJobs(w).length, 1);
  assert.equal(fake.deciderCalls().length, 1);
  assert.equal(record(w)?.decided_by, 'decisions');
});

const manyThreads = (w: World, step?: 'baseline') =>
  w.services.store.commit({
    opId: 'many',
    origin: 'sync',
    ...(step ? { step } : {}),
    writes: [
      { ...accountWrite, aiAllowed: true },
      ...folderWrites,
      ...Array.from({ length: 12 }, (_, i) => shipping(`n${i}`, i, `T-${i}`)),
    ],
  });

const decidedByModel = (w: World) =>
  w.services.store.read(q =>
    q.all("SELECT 1 AS one FROM thread_record WHERE decided_by IN ('decisions', 'thinking')"),
  ).length;

test('background AI switched off mid-run: the later batches are never sent', async () => {
  const ref: { w?: World } = {};
  const fake = fakeTransport({
    onDecide: () =>
      void ref.w!.call('Settings/set', { opId: 'off', patch: { ai: { background: false } } }),
  });
  const w = (ref.w = await world(fake.transport));
  await consentNow(w);
  manyThreads(w);
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 1);
});

test('a rate limit stops the run and keeps the attempt budget', async () => {
  const fake = fakeTransport({ fail: new AiCallError('rateLimited', 'slow down', 30_000) });
  const w = await world(fake.transport);
  await consentNow(w);
  manyThreads(w);
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 1);
  const rows = w.services.store.read(q =>
    q.all<{ state: string; attempts: number; next_at: number }>(
      "SELECT state, attempts, next_at FROM jobs WHERE kind = 'decide'",
    ),
  );
  assert.equal(rows.length, 12);
  for (const r of rows) {
    assert.equal(r.state, 'queued');
    assert.equal(r.attempts, 0);
    assert.ok(r.next_at > w.clock.now());
  }
});

test('mail stored before the runner woke is caught up by the backfill wake', async () => {
  const fake = fakeTransport();
  const w = await world(fake.transport);
  await consentNow(w);
  manyThreads(w, 'baseline');
  await runJobs(w.services, w.clock.now());
  assert.equal(decideJobs(w).length, 12);
  assert.equal(decidedByModel(w) > 0, true);
});

test('saving a key catches up the mail the queue skipped without one', async () => {
  const opts: { keys: 'env' | 'none' } = { keys: 'none' };
  const fake = fakeTransport(opts);
  const w = await world(fake.transport);
  await consentNow(w);
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  assert.deepEqual(decideJobs(w), []);
  opts.keys = 'env';
  await w.call('Ai/setKey', { provider: 'groq', key: 'made-up-test-key' });
  await runJobs(w.services, w.clock.now());
  assert.equal(record(w)?.decided_by, 'decisions');
});

const placed = (w: World) =>
  w.services.store.read(q =>
    q.get<{
      section: string;
      treatment: string;
      facts_json: string | null;
      topics_json: string | null;
    }>(
      `SELECT r.section, r.treatment, r.facts_json, r.topics_json FROM thread_record r
      JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = 'T-thread'`,
    ),
  );

const PARCEL =
  'Your parcel ships with Pelican Post. Tracking number PP-48213-77. It arrives on 3 December.';

const seedParcel = (w: World) =>
  w.services.store.commit({
    opId: 'seed-parcel',
    origin: 'sync',
    writes: [
      { ...accountWrite, aiAllowed: true },
      ...folderWrites,
      { ...shipping('m1', 5), snippet: PARCEL },
    ],
  });

const PARCEL_ANSWER = {
  ...ANSWER,
  kind: 'shipping',
  short: 'Arrives 3 December with Pelican Post (PP-48213-77).',
  facts: {
    'arrival date': '3 December',
    carrier: 'Pelican Post',
    'tracking number': 'PP-48213-77',
  },
};

test('our shipped blocks place new mail: the shipping brief with its facts copied exactly', async () => {
  const fake = fakeTransport({ answer: PARCEL_ANSWER });
  const w = await world(fake.transport);
  await consentNow(w);
  seedParcel(w);
  await runJobs(w.services, w.clock.now());
  const prompt = fake.deciderCalls()[0].messages[1]?.content ?? '';
  assert.match(prompt, /Listed kinds: [^\n]*shipping/);
  assert.match(prompt, /Facts to copy: [^\n]*arrival date; carrier; tracking number/);
  const got = placed(w);
  assert.equal(got?.section, 'updates');
  assert.equal(got?.treatment, 'brief');
  assert.deepEqual(JSON.parse(got?.facts_json ?? 'null'), [
    { name: 'arrival date', value: '3 December' },
    { name: 'carrier', value: 'Pelican Post' },
    { name: 'tracking number', value: 'PP-48213-77' },
  ]);
});

test('a brief missing a fact keeps the exact ones and is shown in full', async () => {
  const { 'tracking number': _gone, ...two } = PARCEL_ANSWER.facts;
  const fake = fakeTransport({ answer: { ...PARCEL_ANSWER, facts: two } });
  const w = await world(fake.transport);
  await consentNow(w);
  seedParcel(w);
  await runJobs(w.services, w.clock.now());
  const got = placed(w);
  assert.equal(got?.treatment, 'full');
  assert.equal(JSON.parse(got?.facts_json ?? 'null').length, 2);
});

/** Your data folder in memory, read by the real block loader. */
function userFiles(files: Record<string, unknown>): BlockFiles {
  const map = new Map(Object.entries(files).map(([path, json]) => [path, JSON.stringify(json)]));
  return {
    list: async folder =>
      [...map.keys()]
        .filter(p => p.startsWith(folder) && !p.slice(folder.length).includes('/'))
        .map(p => p.slice(folder.length)),
    read: async path => map.get(path),
    write: async (path, text) => void map.set(path, text),
    remove: async path => void map.delete(path),
    watch: () => () => undefined,
  };
}

test('the running block loader: your topic section is asked about and its match written to the record', async () => {
  const fake = fakeTransport({
    answer: { ...ANSWER, topics: [{ topic: 'parcels from pelican', sure: false }] },
  });
  const user = userFiles({
    'home.json': { sections: ['parcels', 'needsYou', 'updates', 'newPeople', 'waitingOn'] },
    'sections/parcels.json': { title: 'Parcels', match: { topic: 'Parcels from Pelican' } },
  });
  const w = await world(fake.transport, { user });
  await consentNow(w);
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  assert.match(fake.deciderCalls()[0].messages[1]?.content ?? '', /Topics: parcels from pelican/);
  const got = placed(w);
  assert.deepEqual(JSON.parse(got?.topics_json ?? 'null'), [
    { topic: 'parcels from pelican', sure: false },
  ]);
  assert.equal(got?.section, 'parcels');
});

/* Machine mail is decided per kind; mail from people is decided per email (RETHINK.md Part 1 item 4). */

const DEALS = {
  ...ANSWER,
  job: 'other',
  kind: 'shop deals',
  why: 'A shop offers a sale.',
  short: null,
};

const deals = (remoteId: string, minutes: number, thread: string, subject: string) =>
  msg(remoteId, thread, minutes, {
    from: { address: 'deals@shop.example', name: 'Pelican Shop' },
    subject,
    snippet: 'This week only, everything in the shop is cheaper.',
    listUnsubscribe: { urls: ['https://shop.example/unsubscribe'], oneClick: true },
    listAuthenticated: true,
  });

const recordOf = (w: World, thread: string) =>
  w.services.store.read(q =>
    q.get<{
      job: string;
      kind: string | null;
      section: string;
      treatment: string;
      decided_from: string;
      decided_by: string;
      model: string | null;
      why: string;
    }>(
      `SELECT r.job, r.kind, r.section, r.treatment, r.decided_from, r.decided_by, r.model, r.why FROM thread_record r
      JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = ?`,
      thread,
    ),
  );

const shape = (r: ReturnType<typeof recordOf>) =>
  r && { job: r.job, kind: r.kind, section: r.section, treatment: r.treatment };

async function firstOfKind(fake: ReturnType<typeof fakeTransport>) {
  const w = await world(fake.transport);
  await consentNow(w);
  w.services.store.commit({
    opId: 'seed',
    origin: 'sync',
    writes: [
      { ...accountWrite, aiAllowed: true },
      ...folderWrites,
      deals('d1', 5, 'T-a', 'Save 20% this week'),
    ],
  });
  await runJobs(w.services, w.clock.now());
  return w;
}

const arrive = (w: World, opId: string, ...writes: ReturnType<typeof msg>[]) =>
  w.services.store.commit({ opId, origin: 'sync', writes });

test("the next email of a machine kind takes the kind's last sure decision, with no model call", async () => {
  const fake = fakeTransport({ answer: DEALS });
  const w = await firstOfKind(fake);
  assert.equal(fake.deciderCalls().length, 1);
  const first = recordOf(w, 'T-a');
  assert.equal(first?.decided_by, 'decisions');
  assert.ok(['full', 'hidden'].includes(first?.treatment ?? ''), first?.treatment);

  arrive(w, 'd2', deals('d2', 9, 'T-b', 'Save 30% this week'));
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 1);
  const next = recordOf(w, 'T-b');
  assert.deepEqual(shape(next), shape(first));
  assert.equal(next?.decided_by, 'decisions');
  assert.equal(next?.model, first?.model);
  assert.equal(next?.why, 'Decided like the last email of this kind.');
});

test('a different subject shape from the same shop is a new kind and asks the model', async () => {
  const fake = fakeTransport({ answer: DEALS });
  const w = await firstOfKind(fake);
  arrive(w, 'd2', deals('d2', 9, 'T-b', 'Your receipt from Pelican Shop'));
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 2);
});

test('a correction to a kind applies to the whole kind: the next one follows it', async () => {
  const fake = fakeTransport({ answer: DEALS });
  const w = await firstOfKind(fake);
  w.clock.advance(60_000);
  w.services.store.commit({
    opId: 'fix',
    origin: 'local',
    writes: [{ ...correction, remoteThreadId: 'T-a', decidedFrom: 'd1' }],
  });
  w.clock.advance(60_000);
  arrive(w, 'd2', deals('d2', 9, 'T-b', 'Save 30% this week'));
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 1);
  const next = recordOf(w, 'T-b');
  assert.deepEqual(
    { job: next?.job, section: next?.section, treatment: next?.treatment, by: next?.decided_by },
    { job: 'read', section: 'newsletters', treatment: 'full', by: 'kind' },
  );
  assert.equal(next?.model, null);
  assert.equal(next?.why, 'You moved one of this kind here.');

  // Reading the conversation touches its thread without a newer email: the inherited decision stands.
  w.services.store.commit({
    opId: 'read-d2',
    origin: 'local',
    writes: [{ kind: 'flags', accountId: ACCOUNT, target: { remoteThreadId: 'T-b' }, seen: true }],
  });
  const afterRead = recordOf(w, 'T-b');
  assert.equal(afterRead?.section, 'newsletters');
  assert.equal(afterRead?.decided_by, 'kind');

  // A copy of the correction is not a correction: a newer email in that conversation is decided again.
  arrive(w, 'd3', deals('d3', 30, 'T-b', 'Save 40% this week'));
  const fallback = w.services.store.read(q =>
    q.get<{ decided_from: string; decided_by: string }>(
      "SELECT r.decided_from, r.decided_by FROM thread_record r JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = 'T-b'",
    ),
  );
  assert.deepEqual({ ...fallback }, { decided_from: 'd3', decided_by: 'facts' });
  await runJobs(w.services, w.clock.now());
  const again = recordOf(w, 'T-b');
  assert.equal(again?.decided_from, 'd3');
  assert.equal(again?.decided_by, 'kind');
  assert.equal(again?.section, 'newsletters');
});

test('an inherited correction is not itself the kind correction', async () => {
  const fake = fakeTransport({ answer: DEALS });
  const w = await firstOfKind(fake);
  w.clock.advance(60_000);
  w.services.store.commit({
    opId: 'fix',
    origin: 'local',
    writes: [{ ...correction, remoteThreadId: 'T-a', decidedFrom: 'd1' }],
  });
  w.clock.advance(60_000);
  arrive(w, 'd2', deals('d2', 9, 'T-b', 'Save 30% this week'));
  await runJobs(w.services, w.clock.now());
  assert.equal(recordOf(w, 'T-b')?.decided_by, 'kind');

  const before = w.services.store.read(q =>
    q.get<{ id: number }>(
      `SELECT h.id FROM thread_record_history h JOIN threads t ON t.id = h.thread_id
      WHERE t.remote_id = 'T-a' ORDER BY h.id DESC LIMIT 1`,
    ),
  );
  assert.ok(before);
  w.services.store.commit({
    opId: 'undo-fix',
    origin: 'local',
    writes: [
      { kind: 'recordRestore', accountId: ACCOUNT, remoteThreadId: 'T-a', historyId: before.id },
    ],
  });
  assert.equal(recordOf(w, 'T-a')?.decided_by, 'decisions');

  arrive(w, 'd3', deals('d3', 12, 'T-c', 'Save 40% this week'));
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 1);
  assert.deepEqual(shape(recordOf(w, 'T-c')), shape(recordOf(w, 'T-a')));
  assert.notEqual(recordOf(w, 'T-c')?.section, 'newsletters');
});

test("a correction stays the kind's word after a model writes a short version under it", async () => {
  const fake = fakeTransport({ answer: DEALS });
  const w = await firstOfKind(fake);
  w.clock.advance(60_000);
  w.services.store.commit({
    opId: 'fix',
    origin: 'local',
    writes: [
      { ...correction, remoteThreadId: 'T-a', decidedFrom: 'd1', job: 'update', treatment: 'line' },
    ],
  });
  w.clock.advance(60_000);
  arrive(w, 'd2', deals('d2', 9, 'T-b', 'Save 30% this week'));
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 2);
  assert.equal(recordOf(w, 'T-b')?.decided_by, 'decisions');
  assert.equal(recordOf(w, 'T-b')?.section, 'newsletters');
  w.clock.advance(60_000);
  arrive(w, 'd3', deals('d3', 12, 'T-c', 'Save 40% this week'));
  await runJobs(w.services, w.clock.now());
  assert.equal(fake.deciderCalls().length, 3);
  assert.equal(recordOf(w, 'T-c')?.section, 'newsletters');
  assert.equal(recordOf(w, 'T-c')?.job, 'update');
});

test('a kind shown as a short version asks once for its own short, with the job given', async () => {
  const fake = fakeTransport();
  const w = await world(fake.transport);
  await consentNow(w);
  seedMail(w);
  await runJobs(w.services, w.clock.now());
  const first = recordOf(w, 'T-thread');
  assert.ok(['line', 'brief'].includes(first?.treatment ?? ''), first?.treatment);
  arrive(w, 'm9', shipping('m9', 20, 'T-other'));
  await runJobs(w.services, w.clock.now());
  const calls = fake.deciderCalls();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].model.model, 'openai/gpt-oss-20b');
  assert.match(calls[1].messages[1].content ?? '', /Job \(given\): update/);
  assert.equal(recordOf(w, 'T-other')?.kind, 'shipping notices');
});

test('runDecides prefetches missing bodies before deciding and routes owner-replied threads to waitingOn', async () => {
  const fake = fakeTransport({
    answer: {
      ...ANSWER,
      job: 'ask',
      action: { kind: 'link', label: 'Track order', link: 1 },
    },
  });
  const w = await world(fake.transport);
  await consentNow(w);
  const prefetched: string[] = [];
  const origAccounts = w.services.accounts;
  const patchedServices = {
    ...w.services,
    accounts: {
      ...origAccounts,
      status: () => ({ status: { state: 'ok' } }),
      async openThread(accountId: string, remoteThreadId: string, opts?: { lane?: string }) {
        prefetched.push(`${accountId}:${remoteThreadId}:${opts?.lane ?? ''}`);
        w.services.store.commit({
          opId: `prefetch-${remoteThreadId}`,
          origin: 'sync',
          writes: [
            {
              kind: 'body',
              accountId,
              remoteId: 'm1',
              body: {
                text: 'Can you confirm your shipping address before we ship?',
                html: '<p>Can you confirm your shipping address before we ship? <a href="https://track.example/pkg-9">Track order</a></p>',
              },
            },
          ],
        });
      },
    },
  } as unknown as typeof w.services;

  w.services.store.commit({
    opId: 'seed-replied',
    origin: 'sync',
    writes: [
      { ...accountWrite, aiAllowed: true },
      ...folderWrites,
      msg('m1', 'T-thread', 5, {
        from: { address: 'support@shop.example', name: 'Shop Support' },
        subject: 'Question about your order',
        snippet: 'Can you confirm your shipping address?',
      }),
      msg('m2', 'T-thread', 10, {
        from: { address: 'owner@mail.example', name: 'Owner' },
        to: [{ address: 'support@shop.example' }],
        subject: 'Re: Question about your order',
        snippet: 'Confirmed — please let me know when it ships.',
        flags: { seen: true, flagged: false, draft: false, fromMe: true },
      }),
    ],
  });

  await runJobs(patchedServices, w.clock.now());
  assert.deepEqual(prefetched, [`${ACCOUNT}:T-thread:prefetch`]);
  const prompt = fake.deciderCalls()[0]?.messages[1]?.content ?? '';
  assert.match(prompt, /Can you confirm your shipping address before we ship\?/);
  assert.match(prompt, /\[1\] Track order — https:\/\/track\.example\/pkg-9/);
  const row = w.services.store.read(q =>
    q.get<{ section: string; action_json: string | null }>(
      `SELECT r.section, r.action_json FROM thread_record r
       JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = 'T-thread'`,
    ),
  );
  assert.equal(row?.section, 'waitingOn');
  assert.deepEqual(JSON.parse(row?.action_json ?? 'null'), {
    kind: 'link',
    label: 'Track order',
    url: 'https://track.example/pkg-9',
  });
});
