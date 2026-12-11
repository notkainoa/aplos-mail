import assert from 'node:assert/strict';
import test from 'node:test';
import type { EngineMethodName, Input, Output } from '@aplos/contract';
import { createLogger } from '../../src/diag/log';
import { createEngine, laneExtensions } from '../../src/index';
import { openStore } from '../../src/store';
import type { AiChatRequest, AiTransport } from '../../src/ai/host';
import { DECIDER_SYSTEM } from '../../src/ai/decider';
import { localDay } from '../../src/ai/providers';
import type { RecordWrite } from '../../src/ai/record';
import type { MessageWrite } from '../../src/store/port';
import { decideBlocks } from '../../src/ai/impl/decide-blocks';
import type { RedoReport } from '../../src/ai/impl/redo';
import type { BlockFiles } from '../../src/blocks/loader';
import { ACCOUNT, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';
import { manualClock, silentDeadlines } from '../runtime.helpers';
import type { DeadlineRegistry, DeadlineSource } from '../../src/ports/time';
import { BLOCKS_REDO_AT_KEY, BLOCKS_REDO_KEY } from '../../src/ai/module';
import { nextDayStart } from '../../src/ai/impl/redo-saved';

/*
 * B6d: the record's `blocksChanged` hook in the running engine, and plain-facts records placed by the blocks' fixed
 * fields as they are written. Made-up mail on .example domains, a fake model, no network.
 */

const TOPIC = 'parcels from pelican';

const isDecider = (req: AiChatRequest) => req.messages[0]?.content === DECIDER_SYSTEM;

/** Answers every email in the prompt with a sure match for the topic. */
function fakeTransport() {
  const calls: AiChatRequest[] = [];
  const transport: AiTransport = {
    async chat(req) {
      calls.push(req);
      const prompt = req.messages[1]?.content ?? '';
      const ids = [...prompt.matchAll(/^Email (\d+)/gm)].map(m => m[1]);
      const results = ids.map(id => ({
        id,
        job: 'update',
        confidence: 0.95,
        sure: true,
        kind: null,
        why: 'A shop says the parcel is on its way.',
        short: 'Your parcel is on its way.',
        facts: {},
        topics: [{ topic: TOPIC, sure: true }],
      }));
      return {
        content: JSON.stringify({ results }),
        toolCalls: [],
        usage: { prompt: 40, completion: 20 },
      };
    },
    transcribe: () => Promise.resolve({ text: 'words' }),
    models: provider => Promise.resolve({ list: [`${provider}-live`], live: true }),
    check: () => Promise.resolve(),
    setKey: () => Promise.resolve('keychain' as const),
    removeKey: () => Promise.resolve('none' as const),
    keySource: () => 'env' as const,
  };
  return { transport, deciderCalls: () => calls.filter(isDecider) };
}

/** Your data folder in memory, read by the real block loader; `edit` changes it as another app would. */
function userFiles(files: Record<string, unknown>) {
  const map = new Map(Object.entries(files).map(([path, json]) => [path, JSON.stringify(json)]));
  const listeners = new Set<(path: string) => void>();
  const files_: BlockFiles = {
    list: async folder =>
      [...map.keys()]
        .filter(p => p.startsWith(folder) && !p.slice(folder.length).includes('/'))
        .map(p => p.slice(folder.length)),
    read: async path => map.get(path),
    write: async (path, text) => void map.set(path, text),
    remove: async path => void map.delete(path),
    watch: changed => {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    },
  };
  const edit = (path: string, json: unknown | undefined) => {
    if (json === undefined) map.delete(path);
    else map.set(path, JSON.stringify(json));
    for (const changed of listeners) changed(path);
  };
  return { files: files_, edit };
}

interface WorldOptions {
  file?: ReturnType<typeof tempDb>;
  clock?: ReturnType<typeof manualClock>;
  deadlines?: DeadlineRegistry;
}

async function world(transport: AiTransport, user?: BlockFiles, options: WorldOptions = {}) {
  const file = options.file ?? tempDb();
  const clock = options.clock ?? manualClock();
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
    ports: {
      deadlines: options.deadlines ?? silentDeadlines(),
      aiTransport: transport,
      ...(user ? { blockFiles: { user } } : {}),
    },
  });
  engine.services.ai.useTransport(transport);
  const window = engine.connect();
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    window.call(method, args) as Promise<Output<M>>;
  return { engine, call, clock, store, file, services: engine.services };
}

type World = Awaited<ReturnType<typeof world>>;

const shipping = (remoteId: string, thread: string, minutes: number) =>
  msg(remoteId, thread, minutes, {
    from: { address: 'pelican@shop.example', name: 'Pelican Shop' },
    subject: `Your order ${thread}`,
    snippet: 'Your parcel ships with Pelican Post and arrives soon.',
    listUnsubscribe: { urls: ['https://shop.example/unsubscribe'], oneClick: true },
    listAuthenticated: true,
  });

const hello = (remoteId: string, thread: string) =>
  msg(remoteId, thread, 5, { snippet: 'Hi, I read your post and wanted to say hello.' });

const seed = (w: World, writes: readonly MessageWrite[]) =>
  w.services.store.commit({
    opId: 'seed',
    origin: 'sync',
    writes: [{ ...accountWrite, aiAllowed: true }, ...folderWrites, ...writes],
  });

const recordOf = (w: World, thread: string) =>
  w.services.store.read(q =>
    q.get<{ section: string; treatment: string; decided_by: string; topics_json: string | null }>(
      `SELECT r.section, r.treatment, r.decided_by, r.topics_json FROM thread_record r
      JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = ?`,
      thread,
    ),
  );

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(done(), 'timed out waiting for the redo');
}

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

const HOME = { sections: ['needsYou', 'updates', 'newPeople', 'waitingOn'] };
const NOBODY_NEW = { title: 'New people', match: { job: 'newPerson', sender: 'nobody.example' } };
const PARCELS = { title: 'Parcels', match: { topic: TOPIC } };

test('a first email from someone new is placed in New people by the shipped blocks as it is written', async () => {
  const fake = fakeTransport();
  const w = await world(fake.transport);
  seed(w, [hello('m1', 'T-hello')]);
  assert.deepEqual(
    { ...recordOf(w, 'T-hello') },
    {
      section: 'newPeople',
      treatment: 'full',
      decided_by: 'facts',
      topics_json: null,
    },
  );
  assert.equal(fake.deciderCalls().length, 0);
  await w.engine.close();
});

test('your sender section places new mail at ingest, with no model', async () => {
  const fake = fakeTransport();
  const { files } = userFiles({
    'home.json': { sections: ['shop', ...HOME.sections] },
    'sections/shop.json': { title: 'Shop', match: { sender: 'shop.example' } },
  });
  const w = await world(fake.transport, files);
  seed(w, [shipping('m1', 'T-shop', 5)]);
  assert.equal(recordOf(w, 'T-shop')?.section, 'shop');
  assert.equal(recordOf(w, 'T-shop')?.decided_by, 'facts');
  assert.equal(fake.deciderCalls().length, 0);
  await w.engine.close();
});

test('an external block edit moves plain-facts records at once; a correction stays', async () => {
  const fake = fakeTransport();
  const user = userFiles({ 'home.json': HOME, 'sections/newPeople.json': NOBODY_NEW });
  const w = await world(fake.transport, user.files);
  seed(w, [hello('m1', 'T-hello'), hello('m2', 'T-mine')]);
  assert.equal(recordOf(w, 'T-hello')?.section, 'needsYou');
  const correction: RecordWrite = {
    kind: 'record',
    accountId: ACCOUNT,
    remoteThreadId: 'T-mine',
    decidedFrom: 'm2',
    job: 'ask',
    section: 'needsYou',
    treatment: 'full',
    why: 'You moved it.',
    sure: true,
    decidedBy: 'you',
  };
  w.services.store.commit({ opId: 'fix', origin: 'local', writes: [correction] });
  user.edit('sections/newPeople.json', undefined);
  await until(() => recordOf(w, 'T-hello')?.section === 'newPeople');
  assert.equal(recordOf(w, 'T-hello')?.decided_by, 'facts');
  assert.equal(recordOf(w, 'T-mine')?.section, 'needsYou');
  assert.equal(recordOf(w, 'T-mine')?.decided_by, 'you');
  assert.equal(fake.deciderCalls().length, 0);
  // New mail after the edit is placed by the new blocks too.
  w.services.store.commit({ opId: 'later', origin: 'sync', writes: [hello('m3', 'T-later')] });
  assert.equal(recordOf(w, 'T-later')?.section, 'newPeople');
  await w.engine.close();
});

async function topicWorld() {
  const fake = fakeTransport();
  const user = userFiles({ 'home.json': HOME });
  const w = await world(fake.transport, user.files);
  await consentNow(w);
  seed(w, [shipping('m1', 'T-recent', 5), shipping('m2', 'T-old', -30 * 24 * 60)]);
  user.edit('home.json', { sections: ['parcels', ...HOME.sections] });
  user.edit('sections/parcels.json', PARCELS);
  return { fake, w };
}

test('a new topic section is asked about for the last two weeks only, and its match written', async () => {
  const { fake, w } = await topicWorld();
  await until(() => recordOf(w, 'T-recent')?.section === 'parcels');
  assert.ok(fake.deciderCalls().length > 0);
  const asked = fake.deciderCalls().map(c => c.messages[1]?.content ?? '');
  assert.ok(asked.every(p => p.includes('Your order T-recent') && !p.includes('T-old')));
  assert.deepEqual(JSON.parse(recordOf(w, 'T-recent')?.topics_json ?? 'null'), [
    { topic: TOPIC, sure: true },
  ]);
  assert.equal(recordOf(w, 'T-old')?.topics_json, null);
  assert.notEqual(recordOf(w, 'T-old')?.section, 'parcels');
  await w.engine.close();
});

test('a spent daily cap leaves topic work queued and asks nothing', async () => {
  const fake = fakeTransport();
  const user = userFiles({
    'home.json': { sections: ['parcels', ...HOME.sections] },
    'sections/parcels.json': PARCELS,
  });
  const w = await world(fake.transport, user.files);
  await w.call('Settings/set', {
    opId: 'cap',
    patch: { ai: { dailyCap: { enabled: true, tokens: 50 } } },
  });
  await consentNow(w);
  seed(w, [shipping('m1', 'T-recent', 5)]);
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
  const { compiled } = await decideBlocks(w.services);
  const report = (await w.services.blocksChanged!.onBlocksChanged(compiled)) as RedoReport;
  assert.deepEqual(report, { moved: 0, decided: 0, left: 1 });
  assert.equal(fake.deciderCalls().length, 0);
  assert.equal(recordOf(w, 'T-recent')?.topics_json, null);
  await w.engine.close();
});

test('with AI off a block change queues no model work', async () => {
  const fake = fakeTransport();
  const user = userFiles({
    'home.json': { sections: ['parcels', ...HOME.sections] },
    'sections/parcels.json': PARCELS,
  });
  const w = await world(fake.transport, user.files);
  seed(w, [shipping('m1', 'T-recent', 5)]);
  const { compiled } = await decideBlocks(w.services);
  const report = (await w.services.blocksChanged!.onBlocksChanged(compiled)) as RedoReport;
  assert.equal(report.left, 0);
  assert.equal(report.decided, 0);
  assert.equal(fake.deciderCalls().length, 0);
  assert.equal(recordOf(w, 'T-recent')?.decided_by, 'facts');
  await w.engine.close();
});

/** The deadline sources the engine registers, so a test can fire one as the timer loop would. */
function caughtDeadlines() {
  const sources = new Map<string, DeadlineSource>();
  const registry: DeadlineRegistry = {
    register: source => {
      sources.set(source.id, source);
      return () => void sources.delete(source.id);
    },
    changed: () => undefined,
  };
  return { registry, redo: () => sources.get('blocksRedo')! };
}

const metaOf = (w: World, key: string) =>
  w.services.store.read(
    q => q.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value,
  );

const PARCEL_FILES = {
  'home.json': { sections: ['parcels', ...HOME.sections] },
  'sections/parcels.json': PARCELS,
};

/** A block change with the day's cap spent: the topic work is saved for the next day. */
async function cappedWorld(options: WorldOptions = {}) {
  const fake = fakeTransport();
  const user = userFiles(PARCEL_FILES);
  const w = await world(fake.transport, user.files, options);
  await w.call('Settings/set', {
    opId: 'cap',
    patch: { ai: { dailyCap: { enabled: true, tokens: 50 } } },
  });
  await consentNow(w);
  seed(w, [shipping('m1', 'T-recent', 5)]);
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
  const { compiled } = await decideBlocks(w.services);
  const report = (await w.services.blocksChanged!.onBlocksChanged(compiled)) as RedoReport;
  assert.deepEqual(report, { moved: 0, decided: 0, left: 1 });
  return { fake, user, w };
}

test('the cap stops a block redo: its work is saved, and resumes once the day turns, asked once', async () => {
  const caught = caughtDeadlines();
  const { fake, w } = await cappedWorld({ deadlines: caught.registry });
  assert.ok(metaOf(w, BLOCKS_REDO_KEY));
  const due = nextDayStart(w.clock.now());
  assert.equal(await caught.redo().next(), due);
  assert.equal(metaOf(w, BLOCKS_REDO_AT_KEY), String(due));
  w.clock.advance(due - w.clock.now() + 60_000);
  await caught.redo().fire(w.clock.now());
  assert.equal(fake.deciderCalls().length, 1);
  assert.equal(recordOf(w, 'T-recent')?.section, 'parcels');
  assert.equal(metaOf(w, BLOCKS_REDO_KEY), undefined);
  assert.equal(await caught.redo().next(), undefined);
  await caught.redo().fire(w.clock.now());
  assert.equal(fake.deciderCalls().length, 1);
  await w.engine.close();
});

const savedBlocks = (w: World) => {
  const saved = metaOf(w, BLOCKS_REDO_KEY);
  return saved === undefined ? undefined : (JSON.parse(saved) as { blocks: string }).blocks;
};

test('a newer block change replaces the saved work', async () => {
  const caught = caughtDeadlines();
  const { fake, user, w } = await cappedWorld({ deadlines: caught.registry });
  const before = savedBlocks(w);
  user.edit('home.json', HOME);
  user.edit('sections/parcels.json', undefined);
  await until(() => savedBlocks(w) !== before);
  w.clock.advance(nextDayStart(w.clock.now()) - w.clock.now() + 60_000);
  await caught.redo().fire(w.clock.now());
  // The old topic is never asked about; the new blocks' own work (the shipped briefs) is.
  const asked = fake.deciderCalls().map(c => c.messages[1]?.content ?? '');
  assert.ok(asked.every(p => !p.includes(TOPIC)));
  assert.notEqual(recordOf(w, 'T-recent')?.section, 'parcels');
  assert.equal(metaOf(w, BLOCKS_REDO_KEY), undefined);
  await w.engine.close();
});

test('saved work resumes when the engine starts again on a new day', async () => {
  const { w } = await cappedWorld();
  await w.engine.close();
  w.store.close();
  const clock = manualClock(nextDayStart(w.clock.now()) + 60_000);
  const fake = fakeTransport();
  const again = await world(fake.transport, userFiles(PARCEL_FILES).files, { file: w.file, clock });
  await until(() => recordOf(again, 'T-recent')?.section === 'parcels');
  assert.equal(fake.deciderCalls().length, 1);
  await until(() => metaOf(again, BLOCKS_REDO_KEY) === undefined);
  await again.engine.close();
});

test('a call the cap refuses partway stays saved: new mail spent the day meanwhile', async () => {
  const fake = fakeTransport();
  let spendFirst: (() => void) | undefined;
  const transport: AiTransport = {
    ...fake.transport,
    chat: req => {
      const spend = spendFirst;
      spendFirst = undefined;
      if (isDecider(req) && spend) {
        spend();
        return Promise.reject(new Error('the day is spent'));
      }
      return fake.transport.chat(req);
    },
  };
  const w = await world(transport, userFiles(PARCEL_FILES).files);
  await w.call('Settings/set', {
    opId: 'cap',
    patch: { ai: { dailyCap: { enabled: true, tokens: 50 } } },
  });
  await consentNow(w);
  seed(w, [shipping('m1', 'T-recent', 5)]);
  spendFirst = () =>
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
  const { compiled } = await decideBlocks(w.services);
  const report = (await w.services.blocksChanged!.onBlocksChanged(compiled)) as RedoReport;
  assert.deepEqual(report, { moved: 0, decided: 0, left: 1 });
  assert.equal(savedBlocks(w) !== undefined, true);
  assert.equal(metaOf(w, BLOCKS_REDO_AT_KEY), String(nextDayStart(w.clock.now())));
  await w.engine.close();
});
