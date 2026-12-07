import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineMethodName, Input, Output } from '@aplos/contract';
import { nodeBlockFiles } from '../../../../apps/desktop/src/host/blocks/files';
import { createLogger } from '../../src/diag/log';
import { createEngine, laneExtensions } from '../../src/index';
import { openStore, type MessageWrite, type StorePort } from '../../src/store';
import type { AiChatRequest, AiTransport } from '../../src/ai/host';
import { DECIDER_SYSTEM } from '../../src/ai/decider';
import { runJobs } from '../../src/ai/impl/runner';
import { ACCOUNT, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';
import { manualClock, silentDeadlines } from '../runtime.helpers';

/*
 * V1 end to end in the engine: one made-up account on .example domains, the real block loader on a temp data folder
 * over the shipped defaults, and a fake Groq that answers the decider by subject. No network and no key.
 */

const isDecider = (req: AiChatRequest) => req.messages[0]?.content === DECIDER_SYSTEM;

/** What the fake model answers for an email, by the start of its subject. */
const ANSWERS: Record<string, Record<string, unknown>> = {
  'Can you sign': {
    job: 'ask',
    short: 'Sign the permission form by Friday.',
    facts: { 'what is asked': 'sign the permission form' },
  },
  'Your order': {
    job: 'update',
    kind: 'shipping',
    short: 'Your parcel arrives Thursday.',
    facts: {
      'arrival date': 'Thursday',
      'tracking number': 'ZX-0042-TEST',
      carrier: 'Pelican Post',
    },
  },
  Hello: { job: 'newPerson', short: 'A new neighbour says hello.' },
  'Quote for': { job: 'ask', short: 'The fence quote needs your answer.' },
  'Club news': { job: 'read', short: 'This week at the club.' },
};

function answerFor(block: string) {
  const id = /^Email (\S+)/.exec(block)?.[1];
  const subject = /^Subject: (.*)$/m.exec(block)?.[1] ?? '';
  const key = Object.keys(ANSWERS).find(k => subject.startsWith(k));
  const given = key ? ANSWERS[key] : { job: 'other' };
  return {
    id,
    confidence: 0.95,
    sure: true,
    kind: null,
    why: 'The fake model says so.',
    facts: {},
    topics: [],
    ...given,
  };
}

function fakeGroq() {
  const calls: AiChatRequest[] = [];
  const transport: AiTransport = {
    async chat(req) {
      calls.push(req);
      const prompt = req.messages.at(-1)?.content ?? '';
      const content = isDecider(req)
        ? JSON.stringify({
            results: prompt
              .split(/\n\n(?=Email \S+\n)/)
              .filter(b => b.startsWith('Email '))
              .map(answerFor),
          })
        : '{"summary":"Something arrived.","action":null}';
      return { content, toolCalls: [], usage: { prompt: 40, completion: 20 } };
    },
    transcribe: () => Promise.resolve({ text: 'words' }),
    models: provider => Promise.resolve({ list: [`${provider}-live`], live: true }),
    check: () => Promise.resolve(),
    setKey: () => Promise.resolve('keychain' as const),
    removeKey: () => Promise.resolve('none' as const),
    keySource: () => 'env' as const,
  };
  return { transport, deciderCalls: () => calls.filter(isDecider).length };
}

/** The engine as the app starts it: the store file, your block folder, the fake model. */
async function boot(
  store: StorePort,
  folder: string,
  transport: AiTransport,
  clock: ReturnType<typeof manualClock>,
) {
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
  engine.services.ai.useTransport(transport);
  const window = engine.connect();
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    window.call(method, args) as Promise<Output<M>>;
  return { engine, call, services: engine.services };
}

type App = Awaited<ReturnType<typeof boot>>;

async function rig(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'aplos-v1-blocks-'));
  const file = tempDb();
  const clock = manualClock();
  const fake = fakeGroq();
  const open = () =>
    openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const state = { store: open(), app: undefined as App | undefined };
  state.app = await boot(state.store, folder, fake.transport, clock);
  // Close the engine and its folder watch before removing the folder (#681).
  t.after(async () => {
    await state.app?.engine.close();
    state.store.close();
    await rm(folder, { recursive: true, force: true });
    file.cleanup();
  });
  const app = () => state.app!;
  async function restart() {
    await app().engine.close();
    state.store.close();
    state.store = open();
    state.app = await boot(state.store, folder, fake.transport, clock);
  }
  return { folder, clock, fake, app, restart };
}

type Rig = Awaited<ReturnType<typeof rig>>;

const sync = (
  r: Rig,
  opId: string,
  writes: readonly MessageWrite[],
  extra: readonly object[] = [],
) =>
  r.app().services.store.commit({ opId, origin: 'sync', writes: [...writes, ...extra] as never });

const id = (thread: string) => `${ACCOUNT}:${thread}`;

async function home(r: Rig) {
  return r.app().call('Record/home', {});
}

async function placed(r: Rig) {
  const out = await home(r);
  return new Map(
    out.records.map(rec => [
      rec.conversationId.slice(ACCOUNT.length + 1),
      { section: rec.section, treatment: rec.treatment, decidedBy: rec.decidedBy },
    ]),
  );
}

async function until(what: string, done: () => Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    if (await done()) return;
    await new Promise(r => setTimeout(r, 5));
  }
  assert.fail(`timed out waiting: ${what}`);
}

const sectionOf = async (r: Rig, thread: string) => (await placed(r)).get(thread)?.section;

const person = (address: string, name: string) => ({ from: { address, name } });

const club = (remoteId: string, thread: string, minutes: number) =>
  msg(remoteId, thread, minutes, {
    ...person('news@club.example', 'Lakeside Club'),
    subject: 'Club news this week',
    snippet: 'Read the club news: the courts reopen and the summer league starts.',
    hdr: { list: true },
  });

/** An email you sent, so its person is someone you write to. */
const sent = (remoteId: string, thread: string, minutes: number, to: string) =>
  msg(remoteId, thread, minutes, {
    from: { address: 'owner@mail.example', name: 'Owner' },
    to: [{ address: to }],
    subject: `Sent ${thread}`,
    snippet: 'A note from you.',
    flags: { seen: true, flagged: false, draft: false, fromMe: true },
  });

/** The first sync: one email for each of Home's four sections, and two club newsletters. */
const FIRST: readonly MessageWrite[] = [
  sent('m-to-mara', 'T-to-mara', 0, 'mara@school.example'),
  sent('m-to-fence', 'T-quote', 0, 'fence@builders.example'),
  msg('m-ask', 'T-ask', 1, {
    ...person('mara@school.example', 'Mara Quill'),
    subject: 'Can you sign the form?',
    snippet: 'Can you sign the permission form by Friday?',
  }),
  msg('m-ship', 'T-ship', 2, {
    ...person('pelican@shop.example', 'Pelican Shop'),
    subject: 'Your order shipped',
    snippet: 'Your parcel ships with Pelican Post, tracking ZX-0042-TEST, and arrives Thursday.',
    listUnsubscribe: { urls: ['https://shop.example/unsubscribe'], oneClick: true },
    listAuthenticated: true,
  }),
  msg('m-hello', 'T-hello', 3, {
    ...person('ines@street.example', 'Ines Lark'),
    subject: 'Hello from a new neighbour',
    snippet: 'Hi, I just moved in next door and wanted to say hello.',
  }),
  msg('m-quote', 'T-quote', 4, {
    ...person('fence@builders.example', 'Oak Fences'),
    subject: 'Quote for the fence',
    snippet: 'Here is the quote for the fence. Shall we go ahead?',
  }),
  club('m-club1', 'T-club1', 5),
  club('m-club2', 'T-club2', 6),
];

/** You answered the fence quote and are waiting on them. */
const WAITING = {
  kind: 'workflow',
  accountId: ACCOUNT,
  remoteThreadId: 'T-quote',
  patch: { replyStatus: 'awaitingReply' },
};

async function consent(app: App) {
  await app.call('Settings/set', { opId: 'bg-on', patch: { ai: { background: true } } });
  const got = await app.call('Consent/get', {});
  await app.call('Consent/grant', {
    scope: 'background',
    version: got.currentVersion ?? got.version,
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
  });
}

/** Mail the plain facts sort with AI off, with the job each one should get; only `other` may be hidden. */
const LATER: readonly [MessageWrite, string][] = [
  [
    msg('m-f-hello', 'T-f-hello', 20, {
      ...person('juno@post.example', 'Juno Reed'),
      subject: 'Hi there',
      snippet: 'Hi, I read your post and wanted to say hello.',
    }),
    'newPerson',
  ],
  [
    msg('m-f-ship', 'T-f-ship', 21, {
      ...person('pelican@shop.example', 'Pelican Shop'),
      subject: 'Your order is out for delivery',
      snippet: 'Your parcel ships with Pelican Post and arrives soon.',
      listUnsubscribe: { urls: ['https://shop.example/unsubscribe'], oneClick: true },
      listAuthenticated: true,
    }),
    'update',
  ],
  [
    msg('m-f-news', 'T-f-news', 22, {
      ...person('editor@letters.example', 'Weekly Letters'),
      subject: "This week's issue",
      snippet: "Read this week's issue: essays on gardens and rivers.",
      hdr: { list: true },
      listUnsubscribe: { urls: ['https://letters.example/unsubscribe'], oneClick: true },
    }),
    'read',
  ],
  [
    msg('m-f-ask', 'T-f-ask', 23, {
      ...person('desk@clinic.example', 'Clinic Desk'),
      subject: 'Please confirm your appointment',
      snippet: 'Please confirm your appointment for Friday by replying to this email.',
    }),
    'ask',
  ],
  [
    msg('m-f-promo', 'T-f-promo', 24, {
      ...person('no-reply@offers.example', 'Offers'),
      subject: 'Half price this weekend',
      snippet: 'Half price on everything this weekend, a limited time sale.',
      listUnsubscribe: { urls: ['https://offers.example/unsubscribe'], oneClick: true },
      listAuthenticated: true,
    }),
    'other',
  ],
];

test('V1 end to end: sync, Home, a correction, the agent writes a section and undoes it, a broken file, AI off, a restart', async t => {
  const r = await rig(t);
  await consent(r.app());

  // 1. Sync creates records: the plain facts at once, then the fake model's decisions.
  r.app().services.store.commit({
    opId: 'account',
    origin: 'sync',
    writes: [{ ...accountWrite, aiAllowed: true }, ...folderWrites],
  });
  sync(r, 'first-sync', FIRST, [WAITING]);
  const facts = await placed(r);
  assert.deepEqual([...facts.keys()].sort(), [
    'T-ask',
    'T-club1',
    'T-club2',
    'T-hello',
    'T-quote',
    'T-ship',
  ]);
  await runJobs(r.app().services, r.clock.now());
  assert.ok(r.fake.deciderCalls() > 0, 'the fake model decided');

  // 2. Home: Needs you, Updates, New people and Waiting on first, each email in its section and treatment.
  const first = await home(r);
  assert.deepEqual(first.order.slice(0, 4), ['needsYou', 'updates', 'newPeople', 'waitingOn']);
  const decided = await placed(r);
  assert.deepEqual(Object.fromEntries(decided), {
    'T-ask': { section: 'needsYou', treatment: 'full', decidedBy: 'decisions' },
    'T-ship': { section: 'updates', treatment: 'brief', decidedBy: 'decisions' },
    'T-hello': { section: 'newPeople', treatment: 'full', decidedBy: 'decisions' },
    'T-quote': { section: 'waitingOn', treatment: 'full', decidedBy: 'decisions' },
    'T-club1': { section: 'newsletters', treatment: 'full', decidedBy: 'decisions' },
    'T-club2': { section: 'newsletters', treatment: 'full', decidedBy: 'decisions' },
  });
  const sections = first.records.map(rec => rec.section);
  assert.deepEqual(
    sections.slice(0, 4),
    ['needsYou', 'updates', 'newPeople', 'waitingOn'],
    'records come in home order',
  );
  const ship = first.records.find(rec => rec.conversationId === id('T-ship'));
  assert.ok(
    ship?.facts?.some(f => f.name === 'tracking number' && f.value === 'ZX-0042-TEST'),
    'the shipping treatment copies its facts',
  );

  // 3. A correction wins over the sort: you move one club newsletter to Updates, and the model asked again keeps it.
  const fixed = await r.app().call('Record/correct', {
    opId: 'fix-club2',
    conversationId: id('T-club2'),
    section: 'updates',
    treatment: 'full',
  });
  assert.ok(fixed.undo);
  sync(r, 'club2-again', [club('m-club2b', 'T-club2', 7)]);
  await runJobs(r.app().services, r.clock.now());
  assert.deepEqual((await placed(r)).get('T-club2'), {
    section: 'updates',
    treatment: 'full',
    decidedBy: 'you',
  });

  // 4. The agent's block tool writes a section of yours, and the club's mail moves into it at once.
  const wrote = await r.app().call('Agent/write', {
    action: 'create',
    kind: 'section',
    name: 'club',
    block: { title: 'Club', match: { sender: 'club.example' } },
  });
  assert.equal(wrote.ok, true, wrote.reason);
  assert.ok(wrote.undoId);
  await until(
    'the club newsletter moves to Club',
    async () => (await sectionOf(r, 'T-club1')) === 'club',
  );
  assert.ok((await home(r)).order.includes('club'));
  assert.equal(await sectionOf(r, 'T-club2'), 'updates', 'your correction stays');
  assert.equal(await sectionOf(r, 'T-ship'), 'updates');

  // 5. Undo takes the section away again, and the mail moves back.
  const undone = await r.app().call('Agent/undo', { undoId: wrote.undoId! });
  assert.equal(undone.ok, true, undone.reason);
  await until(
    'the club newsletter moves back',
    async () => (await sectionOf(r, 'T-club1')) === 'newsletters',
  );
  assert.equal((await home(r)).order.includes('club'), false);
  assert.equal(await sectionOf(r, 'T-club2'), 'updates');

  // 6. A broken file is skipped with its plain reason, and Home still works.
  const before = Object.fromEntries(await placed(r));
  await writeFile(
    join(r.folder, 'sections', 'bad.json'),
    '{ "title": "Bad", "match": { "job": 7 } }\n',
  );
  await until('the broken file is listed', async () =>
    (await r.app().call('Blocks/read', {})).broken.some(b => b.name === 'bad'),
  );
  const broken = (await r.app().call('Blocks/read', {})).broken.find(b => b.name === 'bad');
  assert.equal(broken?.kind, 'section');
  assert.ok(broken?.reason.length, 'it says why');
  assert.equal(broken?.fallback, 'none');
  const withBroken = await home(r);
  assert.deepEqual(withBroken.order.slice(0, 4), ['needsYou', 'updates', 'newPeople', 'waitingOn']);
  assert.equal(withBroken.order.includes('bad'), false);
  assert.deepEqual(Object.fromEntries(await placed(r)), before);

  // 7. With AI off the plain facts sort new mail, and nothing that should show lands hidden in Everything else.
  await r.app().call('Settings/set', { opId: 'bg-off', patch: { ai: { background: false } } });
  const asked = r.fake.deciderCalls();
  sync(
    r,
    'later-sync',
    LATER.map(([m]) => m),
  );
  await runJobs(r.app().services, r.clock.now());
  assert.equal(r.fake.deciderCalls(), asked, 'no model call with AI off');
  const later = await placed(r);
  for (const [m] of LATER)
    assert.equal(
      later.get(m.remoteThreadId)?.decidedBy,
      'facts',
      `${m.remoteThreadId} is sorted by the plain facts`,
    );
  const wronglyHidden = LATER.filter(
    ([m, job]) =>
      job !== 'other' &&
      (later.get(m.remoteThreadId)?.section ?? 'everythingElse') === 'everythingElse',
  );
  assert.deepEqual(
    wronglyHidden.map(([m]) => m.remoteThreadId),
    [],
    'wrongly hidden stays 0',
  );
  assert.deepEqual(
    later.get('T-f-promo'),
    { section: 'everythingElse', treatment: 'hidden', decidedBy: 'facts' },
    'a sure promo is still filed away',
  );
  assert.deepEqual(later.get('T-ask'), before['T-ask'], 'the earlier decisions stay');

  // 8. A restart keeps everything: the records, your correction, the broken file's reason, and AI still off.
  const kept = { home: await home(r), broken: (await r.app().call('Blocks/read', {})).broken };
  await r.restart();
  await until('the loader is back', async () =>
    (await r.app().call('Blocks/read', {})).broken.some(b => b.name === 'bad'),
  );
  const again = await home(r);
  assert.deepEqual(again.order, kept.home.order);
  assert.deepEqual(
    again.records.map(rec => ({ ...rec, decidedAt: 0 })),
    kept.home.records.map(rec => ({ ...rec, decidedAt: 0 })),
  );
  assert.deepEqual((await r.app().call('Blocks/read', {})).broken, kept.broken);
  assert.deepEqual((await placed(r)).get('T-club2'), {
    section: 'updates',
    treatment: 'full',
    decidedBy: 'you',
  });
  sync(r, 'after-restart', [
    msg('m-f-hello2', 'T-f-hello', 30, {
      ...person('juno@post.example', 'Juno Reed'),
      subject: 'Hi again',
      snippet: 'Hi, one more hello from me.',
    }),
  ]);
  await runJobs(r.app().services, r.clock.now());
  assert.equal(r.fake.deciderCalls(), asked, 'AI is still off after the restart');
});
