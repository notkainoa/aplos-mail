import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineMethodName, Input, Output } from '@aplos/contract';
import { nodeBlockFiles } from '../../../../apps/desktop/src/host/blocks/files';
import { AiCallError, type AiChatRequest, type AiTransport } from '../../src/ai/host';
import { DECIDER_SYSTEM } from '../../src/ai/decider';
import { queueDecide } from '../../src/ai/impl/decide-queue';
import { runJobs } from '../../src/ai/impl/runner';
import { createLogger } from '../../src/diag/log';
import { createEngine, laneExtensions } from '../../src/index';
import { FLAG, openStore, type MessageWrite, type StorePort } from '../../src/store';
import { compileBlocks } from '../../src/blocks/resolve';
import { runRules, type RuleReport } from '../../src/blocks/rules-run/run';
import type { RuleAction, RuleBlock } from '../../src/blocks/types';
import { ACCOUNT, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';
import { manualClock, silentDeadlines } from '../runtime.helpers';
import { blocks, loaded } from './resolve/fixtures';

/*
 * B8: a rule's actions run through `Thread/act` and the notification outbox when a record is placed, at ingest and on
 * a redo, with the real block loader on a temp folder. Made-up mail on .example domains; AI uses a scripted transport.
 */

async function boot(
  store: StorePort,
  folder: string,
  clock: ReturnType<typeof manualClock>,
  transport?: AiTransport,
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
  if (transport) engine.services.ai.useTransport(transport);
  await engine.services.blocks!.open();
  const window = engine.connect();
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    window.call(method, args) as Promise<Output<M>>;
  return { engine, call, services: engine.services };
}

type App = Awaited<ReturnType<typeof boot>>;

async function writeRule(folder: string, name: string, rule: RuleBlock) {
  await mkdir(join(folder, 'rules'), { recursive: true });
  await writeFile(join(folder, 'rules', `${name}.json`), JSON.stringify(rule));
}

async function rig(t: TestContext, rules: Record<string, RuleBlock>, transport?: AiTransport) {
  const folder = await mkdtemp(join(tmpdir(), 'aplos-b8-rules-'));
  for (const [name, rule] of Object.entries(rules)) await writeRule(folder, name, rule);
  const file = tempDb();
  const clock = manualClock();
  const open = () =>
    openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const state = { store: open(), app: undefined as App | undefined };
  state.app = await boot(state.store, folder, clock, transport);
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
    state.app = await boot(state.store, folder, clock, transport);
  }
  return { folder, app, restart, clock };
}

type Rig = Awaited<ReturnType<typeof rig>>;

let ops = 0;
const sync = async (r: Rig, writes: readonly object[]) => {
  r.app().services.store.commit({ opId: `sync-${++ops}`, origin: 'sync', writes: writes as never });
  return settled(r);
};

const settled = async (r: Rig): Promise<RuleReport> => {
  const reports = await r.app().services.blocks!.rulesSettled();
  return reports.at(-1) ?? { done: [], refused: [], deferred: [], clashes: [] };
};

const id = (thread: string) => `${ACCOUNT}:${thread}`;

const shop = (remoteId: string, thread: string, minutes: number): MessageWrite =>
  msg(remoteId, thread, minutes, {
    from: { address: 'orders@shop.example', name: 'Pelican Shop' },
    subject: 'Your order shipped',
    snippet: 'Your parcel arrives Thursday.',
  });

const friend = (remoteId: string, thread: string, minutes: number): MessageWrite =>
  msg(remoteId, thread, minutes, {
    from: { address: 'mara@friends.example', name: 'Mara Quill' },
    subject: 'Lunch on Friday?',
    snippet: 'Are you free for lunch on Friday?',
  });

const school = (remoteId: string, thread: string, minutes: number): MessageWrite =>
  msg(remoteId, thread, minutes, {
    from: { address: 'trips@school.example', name: 'School Trips' },
    subject: 'Permission slip for the museum trip',
    snippet: 'The school trip leaves at 9 on Friday.',
  });

const setup = [accountWrite, ...folderWrites];
const aiSetup = [{ ...accountWrite, aiAllowed: true }, ...folderWrites];

const DECIDER_ANSWER = {
  id: '1',
  job: 'update',
  confidence: 0.95,
  sure: true,
  kind: 'school notices',
  why: 'The school says the trip is on Friday.',
  short: 'The school trip leaves at 9 on Friday.',
  facts: [],
  topics: [],
};

const isDecider = (req: AiChatRequest) => req.messages[0]?.content === DECIDER_SYSTEM;

function fakeDecider(answer: Record<string, unknown>, error?: AiCallError) {
  const calls: AiChatRequest[] = [];
  const transport: AiTransport = {
    async chat(req) {
      calls.push(req);
      if (isDecider(req) && error) throw error;
      const content = isDecider(req)
        ? JSON.stringify({ results: [answer] })
        : '{"summary":"The school trip is on Friday.","action":null}';
      return { content, toolCalls: [], usage: { prompt: 40, completion: 20 } };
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

async function consentNow(app: App) {
  await app.call('Settings/set', { opId: 'bg', patch: { ai: { background: true } } });
  const got = await app.call('Consent/get', {});
  await app.call('Consent/grant', {
    scope: 'background',
    version: got.currentVersion ?? got.version,
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
  });
}

/** Where a thread is: its folders, read state, status, bookmark and Later date. */
function where(r: Rig, thread: string) {
  return r.app().services.store.read(q => {
    const folders = q
      .all<{ remote_id: string }>(
        `SELECT DISTINCT f.remote_id FROM message_folders mf JOIN folders f ON f.id = mf.folder_id
         JOIN messages m ON m.id = mf.message_id JOIN threads t ON t.id = m.thread_id
         WHERE t.account_id = ? AND t.remote_id = ?
         ORDER BY f.remote_id`,
        ACCOUNT,
        thread,
      )
      .map(f => f.remote_id);
    const unread = q.get<{ n: number }>(
      `SELECT count(*) AS n FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE t.account_id = ? AND t.remote_id = ? AND (m.flags & ${FLAG.seen}) = 0`,
      ACCOUNT,
      thread,
    )!.n;
    const w = q.get<{ status: string; bookmarked: number | null; later_until: number | null }>(
      `SELECT w.status, w.bookmarked, w.later_until FROM thread_workflow w JOIN threads t ON t.id = w.thread_id
       WHERE t.account_id = ? AND t.remote_id = ?`,
      ACCOUNT,
      thread,
    );
    return {
      folders,
      unread,
      status: w?.status ?? 'new',
      bookmarked: w?.bookmarked === 1,
      laterUntil: w?.later_until ?? null,
    };
  });
}

function recordOf(r: Rig, thread: string) {
  return r.app().services.store.read(q =>
    q.get<{ section: string; treatment: string; decided_by: string }>(
      `SELECT r.section, r.treatment, r.decided_by FROM thread_record r JOIN threads t ON t.id = r.thread_id
       WHERE t.account_id = ? AND t.remote_id = ?`,
      ACCOUNT,
      thread,
    ),
  );
}

function notificationsOf(r: Rig, remoteId: string) {
  return r.app().services.store.read(q =>
    q
      .all<{ state: string }>(
        `SELECT n.state FROM notifications n JOIN messages m ON m.id = n.message_id
       WHERE m.account_id = ? AND m.remote_id = ?`,
        ACCOUNT,
        remoteId,
      )
      .map(n => n.state),
  );
}

const opOf = (report: RuleReport, thread: string, action: RuleAction['do']) => {
  const done = report.done.find(d => d.conversationId === id(thread) && d.action.do === action);
  assert.ok(done, `${action} ran on ${thread}`);
  return done.opId;
};

/** A section that takes the shop's mail moves its record, which redoes the conversation. */
async function redoShop(r: Rig) {
  const before = recordOf(r, 'T-ship')?.section;
  await mkdir(join(r.folder, 'sections'), { recursive: true });
  await writeFile(
    join(r.folder, 'sections', 'Shopping.json'),
    JSON.stringify({ title: 'Shopping', match: { sender: 'shop.example' } }),
  );
  await writeFile(
    join(r.folder, 'home.json'),
    JSON.stringify({
      sections: ['Shopping', 'needsYou', 'updates', 'newPeople', 'waitingOn', 'everythingElse'],
    }),
  );
  for (let i = 0; i < 400 && recordOf(r, 'T-ship')?.section === before; i++)
    await new Promise(res => setTimeout(res, 5));
  assert.equal(recordOf(r, 'T-ship')?.section, 'Shopping', 'the redo moved the record');
  return settled(r);
}

const SHOP_RULE: RuleBlock = {
  match: { sender: 'shop.example' },
  actions: [{ do: 'archive' }, { do: 'label', label: 'receipts' }],
};

test('B8: archive and label run at ingest, archive even when Done marks read, and Undo puts it back', async t => {
  const r = await rig(t, { shop: SHOP_RULE });
  await r
    .app()
    .call('Settings/set', { opId: 'done-read', patch: { mail: { doneAction: 'read' } } });
  const report = await sync(r, [
    ...setup,
    shop('m-ship', 'T-ship', 1),
    friend('m-mara', 'T-mara', 2),
  ]);
  assert.deepEqual(report.refused, []);
  assert.deepEqual(where(r, 'T-ship'), {
    folders: ['Label_1'],
    unread: 1,
    status: 'done',
    bookmarked: false,
    laterUntil: null,
  });
  assert.deepEqual(where(r, 'T-mara').folders, ['INBOX'], 'mail no rule matches is left alone');
  assert.equal(where(r, 'T-mara').status, 'new');
  // The rule acts on the mail, never on its record: no section hides it (wrongly hidden stays 0).
  assert.notEqual(recordOf(r, 'T-ship')?.section, 'everythingElse');

  await r
    .app()
    .call('Operation/undo', { opId: opOf(report, 'T-ship', 'archive'), undoOpId: 'u-archive' });
  assert.deepEqual(where(r, 'T-ship').folders, ['INBOX', 'Label_1']);
  assert.equal(where(r, 'T-ship').status, 'new');
  await r
    .app()
    .call('Operation/undo', { opId: opOf(report, 'T-ship', 'label'), undoOpId: 'u-label' });
  assert.deepEqual(where(r, 'T-ship').folders, ['INBOX']);
});

test('B8: a label the account does not have is skipped with a plain reason', async t => {
  const r = await rig(t, {
    shop: {
      match: { sender: 'shop.example' },
      actions: [{ do: 'label', label: 'Garden' }, { do: 'pin' }],
    },
  });
  const report = await sync(r, [...setup, shop('m-ship', 'T-ship', 1)]);
  assert.deepEqual(
    report.refused.map(x => [x.conversationId, x.action, x.reason]),
    [
      [
        id('T-ship'),
        { do: 'label', label: 'Garden' },
        'There is no label Garden in this account, so the rule skipped it.',
      ],
    ],
  );
  assert.equal(where(r, 'T-ship').bookmarked, true, 'pin is a bookmark');
});

test('B8: a clashing pair is skipped and named; the rest of the rules still run', async t => {
  const r = await rig(t, {
    'a-archive': { match: { sender: 'shop.example' }, actions: [{ do: 'archive' }] },
    'b-pin': { match: { sender: 'shop.example' }, actions: [{ do: 'pin' }, { do: 'markRead' }] },
  });
  const report = await sync(r, [...setup, shop('m-ship', 'T-ship', 1)]);
  assert.deepEqual(
    report.clashes.map(c => [
      c.conversationId,
      c.clash.a.action.do,
      c.clash.a.rules,
      c.clash.b.action.do,
      c.clash.b.rules,
    ]),
    [[id('T-ship'), 'archive', ['a-archive'], 'pin', ['b-pin']]],
  );
  const now = where(r, 'T-ship');
  assert.deepEqual(
    [now.folders, now.status, now.bookmarked, now.unread],
    [['INBOX'], 'new', false, 0],
  );
});

test('B8: with AI off a topic rule does not run, and a rule of plain facts does', async t => {
  const r = await rig(t, {
    trips: { match: { topic: 'school trips' }, actions: [{ do: 'pin' }] },
    snooze: { match: { sender: 'friends.example' }, actions: [{ do: 'snooze', days: 2 }] },
  });
  const report = await sync(r, [...setup, friend('m-mara', 'T-mara', 1)]);
  assert.deepEqual(
    report.done.map(d => d.action.do),
    ['snooze'],
  );
  const now = where(r, 'T-mara');
  assert.equal(now.bookmarked, false);
  assert.equal(now.status, 'later');
  assert.equal(now.laterUntil, r.app().services.clock.now() + 2 * 86_400_000);
});

const TRIP_RULES: Record<string, RuleBlock> = {
  'a-archive-school': { match: { sender: 'school.example' }, actions: [{ do: 'archive' }] },
  'z-pin-trip': { match: { topic: 'school trips' }, actions: [{ do: 'pin' }] },
};

const deferredOf = (report: RuleReport, thread: string) =>
  report.deferred.filter(d => d.conversationId === id(thread)).map(d => d.action.do);

test('B8: a fixed-field action that can clash with a topic rule waits for the decide commit', async t => {
  const fake = fakeDecider({
    ...DECIDER_ANSWER,
    topics: [{ topic: 'school trips', sure: true }],
  });
  const r = await rig(t, TRIP_RULES, fake.transport);
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);
  assert.deepEqual(first.done, []);
  assert.deepEqual(where(r, 'T-trip').folders, ['INBOX']);
  assert.equal(fake.deciderCalls().length, 0, 'the test itself runs the queue later');

  await runJobs(r.app().services, r.app().services.clock.now());
  const second = await settled(r);
  assert.equal(fake.deciderCalls().length, 1);
  assert.deepEqual(second.deferred, []);
  assert.deepEqual(
    second.clashes.map(c => [
      c.conversationId,
      c.clash.a.action.do,
      c.clash.a.rules,
      c.clash.b.action.do,
      c.clash.b.rules,
    ]),
    [[id('T-trip'), 'archive', ['a-archive-school'], 'pin', ['z-pin-trip']]],
  );
  assert.deepEqual(where(r, 'T-trip'), {
    folders: ['INBOX'],
    unread: 1,
    status: 'new',
    bookmarked: false,
    laterUntil: null,
  });
});

test('B8: a deferred fixed-field action runs when the decide commit has no matching topic', async t => {
  const fake = fakeDecider(DECIDER_ANSWER);
  const r = await rig(t, TRIP_RULES, fake.transport);
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);
  assert.deepEqual(where(r, 'T-trip').folders, ['INBOX']);

  await runJobs(r.app().services, r.app().services.clock.now());
  const second = await settled(r);
  assert.ok(opOf(second, 'T-trip', 'archive'));
  assert.deepEqual(second.deferred, []);
  assert.deepEqual(second.clashes, []);
  assert.deepEqual(where(r, 'T-trip'), {
    folders: [],
    unread: 1,
    status: 'done',
    bookmarked: false,
    laterUntil: null,
  });
});

test('B8: a fixed-field action runs when no decide job is pending', async t => {
  const fake = fakeDecider(DECIDER_ANSWER);
  const r = await rig(t, TRIP_RULES, fake.transport);
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);

  const wakes = r
    .app()
    .services.store.read(q => q.all<{ id: number }>("SELECT id FROM jobs WHERE kind = 'wake'"));
  assert.ok(wakes.length > 0);
  r.app().services.store.commit({
    opId: 'drop-wakes',
    origin: 'system',
    writes: wakes.map(w => ({ kind: 'job' as const, action: 'delete' as const, id: w.id })),
  });
  const compiled = compileBlocks(
    blocks({
      rules: [
        loaded('a-archive-school', TRIP_RULES['a-archive-school']),
        loaded('z-pin-trip', TRIP_RULES['z-pin-trip']),
      ],
    }),
  );
  const report = runRules(r.app().services, compiled, [id('T-trip')]);
  assert.equal(fake.deciderCalls().length, 0);
  assert.ok(opOf(report, 'T-trip', 'archive'));
  assert.deepEqual(report.deferred, []);
  assert.equal(where(r, 'T-trip').status, 'done');
});

test('B8: a deferred fixed-field action falls back when the decider writes nothing', async t => {
  const fake = fakeDecider({ id: '1' });
  const r = await rig(t, TRIP_RULES, fake.transport);
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);

  await runJobs(r.app().services, r.app().services.clock.now());
  const second = await settled(r);
  assert.ok(opOf(second, 'T-trip', 'archive'));
  assert.deepEqual(second.deferred, []);
  assert.equal(where(r, 'T-trip').status, 'done');
});

test('B8: a deferred fixed-field action falls back when AI is off before the decide job', async t => {
  const fake = fakeDecider(DECIDER_ANSWER);
  const r = await rig(t, TRIP_RULES, fake.transport);
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);

  await r.app().call('Settings/set', { opId: 'ai-off', patch: { ai: { background: false } } });
  await runJobs(r.app().services, r.app().services.clock.now());
  const second = await settled(r);
  assert.equal(fake.deciderCalls().length, 0);
  assert.ok(opOf(second, 'T-trip', 'archive'));
  assert.deepEqual(second.deferred, []);
  assert.equal(where(r, 'T-trip').status, 'done');
});

test('B8: a deferred fixed-field action falls back when AI is off with the decide job queued', async t => {
  const fake = fakeDecider(DECIDER_ANSWER);
  const r = await rig(t, TRIP_RULES, fake.transport);
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);
  assert.equal(queueDecide(r.app().services, ACCOUNT, 'T-trip'), true);

  await r.app().call('Settings/set', { opId: 'ai-off', patch: { ai: { background: false } } });
  await runJobs(r.app().services, r.app().services.clock.now());
  const second = await settled(r);
  assert.equal(fake.deciderCalls().length, 0);
  assert.ok(opOf(second, 'T-trip', 'archive'));
  assert.deepEqual(second.deferred, []);
  assert.equal(where(r, 'T-trip').status, 'done');
});

test('B8: a deferred fixed-field action falls back after the decide retries die', async t => {
  const fake = fakeDecider(DECIDER_ANSWER, new AiCallError('unreachable', 'provider down'));
  const r = await rig(t, TRIP_RULES, fake.transport);
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);

  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) r.clock.advance(4 * 60 * 60_000);
    await runJobs(r.app().services, r.clock.now());
  }
  const second = await settled(r);
  assert.equal(fake.deciderCalls().length, 5);
  assert.equal(
    r
      .app()
      .services.store.read(q =>
        q.get<{ state: string }>("SELECT state FROM jobs WHERE kind = 'decide'"),
      )?.state,
    'dead',
  );
  assert.ok(opOf(second, 'T-trip', 'archive'));
  assert.deepEqual(second.deferred, []);
  assert.equal(where(r, 'T-trip').status, 'done');
});

test('B8: a fixed-field action that cannot clash with the topic rule is not deferred', async t => {
  const fake = fakeDecider(DECIDER_ANSWER);
  const r = await rig(
    t,
    {
      'a-read-school': { match: { sender: 'school.example' }, actions: [{ do: 'markRead' }] },
      'z-pin-trip': { match: { topic: 'school trips' }, actions: [{ do: 'pin' }] },
    },
    fake.transport,
  );
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), []);
  assert.deepEqual(
    first.done.map(d => d.action.do),
    ['markRead'],
  );
  assert.equal(where(r, 'T-trip').unread, 0);
  assert.equal(where(r, 'T-trip').bookmarked, false);
});

test('B8: a topic rule whose fixed fields cannot match does not defer the action', async t => {
  const fake = fakeDecider(DECIDER_ANSWER);
  const r = await rig(
    t,
    {
      'a-archive-school': { match: { sender: 'school.example' }, actions: [{ do: 'archive' }] },
      'z-pin-trip': {
        match: { topic: 'school trips', sender: 'other.example' },
        actions: [{ do: 'pin' }],
      },
    },
    fake.transport,
  );
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), []);
  assert.deepEqual(
    first.done.map(d => d.action.do),
    ['archive'],
  );
  assert.equal(where(r, 'T-trip').status, 'done');
});

test('B8: a redo never repeats an action, even one you undid', async t => {
  const r = await rig(t, { shop: SHOP_RULE });
  const report = await sync(r, [...setup, shop('m-ship', 'T-ship', 1)]);
  await r
    .app()
    .call('Operation/undo', { opId: opOf(report, 'T-ship', 'archive'), undoOpId: 'u-archive' });
  const redo = await redoShop(r);
  assert.deepEqual(
    redo.done.map(d => [d.action.do, d.fresh]),
    [
      ['archive', false],
      ['label', false],
    ],
  );
  assert.deepEqual(where(r, 'T-ship').folders, ['INBOX', 'Label_1'], 'still back where you put it');

  // A new email in the conversation is new mail: the rule runs for it.
  await sync(r, [shop('m-ship2', 'T-ship', 5)]);
  assert.deepEqual(where(r, 'T-ship').folders, ['Label_1']);
});

test('B8: a new email in a conversation you corrected still runs the rules', async t => {
  const r = await rig(t, { shop: SHOP_RULE });
  const report = await sync(r, [...setup, shop('m-ship', 'T-ship', 1)]);
  await r
    .app()
    .call('Operation/undo', { opId: opOf(report, 'T-ship', 'archive'), undoOpId: 'u-archive' });
  await r.app().call('Record/correct', {
    opId: 'fix-ship',
    conversationId: id('T-ship'),
    section: 'updates',
    treatment: 'full',
  });
  await settled(r);
  assert.deepEqual(
    where(r, 'T-ship').folders,
    ['INBOX', 'Label_1'],
    'your correction undoes nothing',
  );

  await sync(r, [shop('m-ship2', 'T-ship', 5)]);
  assert.deepEqual(where(r, 'T-ship').folders, ['Label_1']);
});

test('B8: your own reply is not new mail, so an action you undid stays undone', async t => {
  const r = await rig(t, { shop: SHOP_RULE });
  const report = await sync(r, [...setup, shop('m-ship', 'T-ship', 1)]);
  await r
    .app()
    .call('Operation/undo', { opId: opOf(report, 'T-ship', 'archive'), undoOpId: 'u-archive' });
  await sync(r, [
    msg('m-mine', 'T-ship', 5, {
      from: { address: 'owner@mail.example', name: 'Owner' },
      to: [{ address: 'orders@shop.example' }],
      flags: { seen: true, flagged: false, draft: false, fromMe: true },
      folders: [],
    }),
  ]);
  assert.deepEqual(where(r, 'T-ship').folders, ['INBOX', 'Label_1']);
});

test('B8: notify me writes one row, a redo does not write it again, and Undo clears it', async t => {
  const r = await rig(t, {
    shop: { match: { sender: 'shop.example' }, actions: [{ do: 'notify' }] },
  });
  const report = await sync(r, [
    { ...accountWrite, baselineDoneAt: r.clock.now() },
    ...folderWrites,
    shop('m-ship', 'T-ship', 1),
  ]);
  assert.deepEqual(notificationsOf(r, 'm-ship'), ['pending']);
  const op = opOf(report, 'T-ship', 'notify');
  const redo = await redoShop(r);
  assert.deepEqual(
    redo.done.map(d => [d.action.do, d.fresh]),
    [['notify', false]],
  );
  assert.deepEqual(notificationsOf(r, 'm-ship'), ['pending']);

  await r.app().services.blocks!.undoRule({ opId: op, undoOpId: 'u-notify' });
  assert.deepEqual(notificationsOf(r, 'm-ship'), []);
  r.app().services.blocks!.recordsTouched([id('T-ship')]);
  await settled(r);
  assert.deepEqual(notificationsOf(r, 'm-ship'), [], 'an undone notification stays cleared');
});

test('B8: notify me gives no banner on an account you muted', async t => {
  const r = await rig(t, {
    shop: { match: { sender: 'shop.example' }, actions: [{ do: 'notify' }] },
  });
  await sync(r, [
    { ...accountWrite, notifications: false },
    ...folderWrites,
    shop('m-ship', 'T-ship', 1),
  ]);
  assert.deepEqual(notificationsOf(r, 'm-ship'), []);
});

test('B8: notify me gives an email over a day old no banner, as new mail gets none', async t => {
  const r = await rig(t, {
    shop: { match: { sender: 'shop.example' }, actions: [{ do: 'notify' }] },
  });
  const report = await sync(r, [...setup, shop('m-old', 'T-old', -2 * 24 * 60)]);
  assert.deepEqual(
    report.refused.map(x => x.reason),
    ['That email is more than a day old, so the rule did not notify you.'],
  );
  assert.deepEqual(notificationsOf(r, 'm-old'), []);
});

test('B8: a restart keeps what the rules did and does not do it again', async t => {
  const r = await rig(t, { shop: SHOP_RULE });
  const report = await sync(r, [...setup, shop('m-ship', 'T-ship', 1)]);
  await r
    .app()
    .call('Operation/undo', { opId: opOf(report, 'T-ship', 'archive'), undoOpId: 'u-archive' });
  await r.restart();
  assert.deepEqual(where(r, 'T-ship').folders, ['INBOX', 'Label_1']);
  r.app().services.blocks!.recordsTouched([id('T-ship')]);
  const again = await settled(r);
  assert.deepEqual(
    again.done.map(d => [d.action.do, d.fresh]),
    [
      ['archive', false],
      ['label', false],
    ],
  );
  assert.deepEqual(where(r, 'T-ship').folders, ['INBOX', 'Label_1']);
});

test('B8: an action no rule may take is refused, never run', async t => {
  const r = await rig(t, {});
  await sync(r, [...setup, shop('m-ship', 'T-ship', 1)]);
  const forbidden = ['delete', 'send', 'forward', 'trash'].map(
    name => ({ do: name }) as unknown as RuleAction,
  );
  const compiled = compileBlocks(
    blocks({ rules: [loaded('bad', { match: { sender: 'shop.example' }, actions: forbidden })] }),
  );
  const report = runRules(r.app().services, compiled, [id('T-ship')]);
  assert.deepEqual(report.done, []);
  assert.deepEqual(
    report.refused.map(x => x.reason),
    forbidden.map(
      a =>
        `A rule cannot ${a.do}: rules only archive, label, mark read, snooze, pin and notify you.`,
    ),
  );
  assert.deepEqual(where(r, 'T-ship').folders, ['INBOX']);
});
