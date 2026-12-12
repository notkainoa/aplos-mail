import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineMethodName, Input, Output } from '@aplos/contract';
import { nodeBlockFiles } from '../../../../apps/desktop/src/host/blocks/files';
import { AiCallError, type AiChatRequest, type AiTransport } from '../../src/ai/host';
import { DECIDER_SYSTEM } from '../../src/ai/decider';
import { localDay } from '../../src/ai/providers';
import { queueDecide } from '../../src/ai/impl/decide-queue';
import { runJobs } from '../../src/ai/impl/runner';
import { NOTIFY_META_MAX, type RuleReport } from '../../src/blocks/rules-run/run';
import type { RuleAction, RuleBlock } from '../../src/blocks/types';
import { createLogger } from '../../src/diag/log';
import { createEngine, laneExtensions } from '../../src/index';
import { FLAG, openStore, type MessageWrite, type StorePort } from '../../src/store';
import { ACCOUNT, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';
import { manualClock, silentDeadlines } from '../runtime.helpers';

/*
 * B8 hardening regressions: release/pause unsticking, bounded catch-up & coarse backfill non-execution,
 * multi-account isolation, notify clashes, corrected threads & Trash/Spam exclusion, baseline gating,
 * durable/bounded Operation/undo for notify, and per-record error isolation.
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
  const folder = await mkdtemp(join(tmpdir(), 'aplos-b8-hardening-'));
  for (const [name, rule] of Object.entries(rules)) await writeRule(folder, name, rule);
  const file = tempDb();
  const clock = manualClock();
  const open = () =>
    openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const state = { store: open(), app: undefined as App | undefined };
  state.app = await boot(state.store, folder, clock, transport);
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
  return { folder, file, app, restart, clock };
}

type Rig = Awaited<ReturnType<typeof rig>>;

let ops = 0;
const sync = async (r: Rig, writes: readonly object[]) => {
  r.app().services.store.commit({
    opId: `h-sync-${++ops}`,
    origin: 'sync',
    writes: writes as never,
  });
  return settled(r);
};

const settled = async (r: Rig): Promise<RuleReport> => {
  const reports = await r.app().services.blocks!.rulesSettled();
  return reports.at(-1) ?? { done: [], refused: [], deferred: [], clashes: [] };
};

const id = (thread: string, account = ACCOUNT) => `${account}:${thread}`;

const school = (
  remoteId: string,
  thread: string,
  minutes: number,
  extra: Partial<MessageWrite> = {},
): MessageWrite =>
  msg(remoteId, thread, minutes, {
    from: { address: 'trips@school.example', name: 'School Trips' },
    subject: 'Permission slip for the museum trip',
    snippet: 'The school trip leaves at 9 on Friday.',
    ...extra,
  });

const shop = (
  remoteId: string,
  thread: string,
  minutes: number,
  extra: Partial<MessageWrite> = {},
): MessageWrite =>
  msg(remoteId, thread, minutes, {
    from: { address: 'orders@shop.example', name: 'Pelican Shop' },
    subject: 'Your order shipped',
    snippet: 'Your parcel arrives Thursday.',
    ...extra,
  });

const aiSetup = [{ ...accountWrite, aiAllowed: true, baselineDoneAt: 1 }, ...folderWrites];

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

function fakeDecider(
  opts: {
    answer?: Record<string, unknown>;
    error?: AiCallError;
    onDecide?: (count: number) => void;
    keyed?: (provider: string) => boolean;
  } = {},
) {
  const calls: AiChatRequest[] = [];
  let deciderCount = 0;
  const transport: AiTransport = {
    async chat(req) {
      calls.push(req);
      if (isDecider(req)) {
        deciderCount += 1;
        opts.onDecide?.(deciderCount);
        if (opts.error) throw opts.error;
      }
      const content = isDecider(req)
        ? JSON.stringify({ results: [opts.answer ?? DECIDER_ANSWER] })
        : '{"summary":"The school trip is on Friday.","action":null}';
      return { content, toolCalls: [], usage: { prompt: 40, completion: 20 } };
    },
    transcribe: () => Promise.resolve({ text: 'words' }),
    models: provider => Promise.resolve({ list: [`${provider}-live`], live: true }),
    check: () => Promise.resolve(),
    setKey: () => Promise.resolve('keychain' as const),
    removeKey: () => Promise.resolve('none' as const),
    keySource: provider => (opts.keyed ? (opts.keyed(provider) ? 'env' : 'none') : 'env'),
  };
  return { transport, deciderCalls: () => calls.filter(isDecider) };
}

async function consentNow(app: App) {
  await app.call('Settings/set', { opId: `bg-${++ops}`, patch: { ai: { background: true } } });
  const got = await app.call('Consent/get', {});
  await app.call('Consent/grant', {
    scope: 'background',
    version: got.currentVersion ?? got.version,
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
  });
}

function statusOf(r: Rig, thread: string, account = ACCOUNT) {
  return r.app().services.store.read(q => {
    const w = q.get<{ status: string; bookmarked: number | null; later_until: number | null }>(
      `SELECT w.status, w.bookmarked, w.later_until FROM thread_workflow w JOIN threads t ON t.id = w.thread_id
       WHERE t.account_id = ? AND t.remote_id = ?`,
      account,
      thread,
    );
    const unread = q.get<{ n: number }>(
      `SELECT count(*) AS n FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE t.account_id = ? AND t.remote_id = ? AND (m.flags & ${FLAG.seen}) = 0`,
      account,
      thread,
    )!.n;
    return {
      status: w?.status ?? 'new',
      bookmarked: w?.bookmarked === 1,
      laterUntil: w?.later_until ?? null,
      unread,
    };
  });
}

function notificationsOf(r: Rig, remoteId: string, account = ACCOUNT) {
  return r.app().services.store.read(q =>
    q
      .all<{ state: string }>(
        `SELECT n.state FROM notifications n JOIN messages m ON m.id = n.message_id
         WHERE m.account_id = ? AND m.remote_id = ?`,
        account,
        remoteId,
      )
      .map(n => n.state),
  );
}

const opOf = (report: RuleReport, thread: string, action: RuleAction['do'], account = ACCOUNT) => {
  const done = report.done.find(
    d => d.conversationId === id(thread, account) && d.action.do === action,
  );
  assert.ok(done, `${action} ran on ${thread}`);
  return done.opId;
};

const deferredOf = (report: RuleReport, thread: string, account = ACCOUNT) =>
  report.deferred.filter(d => d.conversationId === id(thread, account)).map(d => d.action.do);

const TRIP_RULES: Record<string, RuleBlock> = {
  'a-archive-school': { match: { sender: 'school.example' }, actions: [{ do: 'archive' }] },
  'z-pin-trip': { match: { topic: 'school trips' }, actions: [{ do: 'pin' }] },
};

test('B8: release on rateLimited, dailyLimit and gatePaused unsticks deferred rules immediately', async t => {
  for (const [label, error] of [
    ['rateLimited', new AiCallError('rateLimited', 'slow down', 30_000)],
    ['dailyLimit', new AiCallError('dailyLimit', 'daily cap hit')],
  ] as const) {
    await t.test(label, async st => {
      const fake = fakeDecider({ error });
      const r = await rig(st, TRIP_RULES, fake.transport);
      await consentNow(r.app());
      const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
      assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);

      await runJobs(r.app().services, r.clock.now());
      const second = await settled(r);
      assert.ok(opOf(second, 'T-trip', 'archive'));
      assert.deepEqual(second.deferred, []);
      assert.equal(statusOf(r, 'T-trip').status, 'done');
    });
  }

  await t.test('gatePaused mid-run', async st => {
    let ref: Rig | undefined;
    const fake = fakeDecider({
      onDecide: n => {
        if (n === 1)
          void ref!.app().call('Settings/set', {
            opId: 'pause-mid-run',
            patch: { ai: { background: false } },
          });
      },
    });
    const r = (ref = await rig(st, TRIP_RULES, fake.transport));
    await consentNow(r.app());
    const threads = Array.from({ length: 12 }, (_, i) => school(`m-${i}`, `T-${i}`, i + 1));
    const first = await sync(r, [...aiSetup, ...threads]);
    assert.equal(first.deferred.length, 12);

    await runJobs(r.app().services, r.clock.now());
    await settled(r);
    // Batch 2 (the remaining threads) was released with gatePaused and must unstick immediately.
    assert.equal(statusOf(r, 'T-11').status, 'done');
  });
});

test('B8: spent daily budget (!budgetOpen) and open Setup session unstick deferred rules', async t => {
  await t.test('!budgetOpen', async st => {
    const fake = fakeDecider();
    const r = await rig(st, TRIP_RULES, fake.transport);
    await consentNow(r.app());
    await r.app().call('Settings/set', {
      opId: 'cap-50',
      patch: { ai: { dailyCap: { enabled: true, tokens: 50 } } },
    });
    const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
    assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);

    r.app().services.store.commit({
      opId: 'spend-cap',
      origin: 'system',
      writes: [
        {
          kind: 'aiUsage',
          day: localDay(r.clock.now()),
          provider: 'groq',
          model: 'openai/gpt-oss-20b',
          lane: 'background',
          requests: 1,
          tokensIn: 100,
        },
      ],
    });
    await runJobs(r.app().services, r.clock.now());
    const second = await settled(r);
    assert.equal(fake.deciderCalls().length, 0);
    assert.ok(opOf(second, 'T-trip', 'archive'));
    assert.equal(statusOf(r, 'T-trip').status, 'done');
  });

  await t.test('setupSessionOpen', async st => {
    const fake = fakeDecider();
    const r = await rig(st, TRIP_RULES, fake.transport);
    await consentNow(r.app());
    const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
    assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);

    const { setupId } = await r.app().call('Setup/begin', { origin: 'onboarding' });
    try {
      await runJobs(r.app().services, r.clock.now());
      const second = await settled(r);
      assert.equal(fake.deciderCalls().length, 0);
      assert.ok(opOf(second, 'T-trip', 'archive'));
      assert.equal(statusOf(r, 'T-trip').status, 'done');
    } finally {
      await r.app().call('Setup/end', { setupId, reason: 'closed' });
    }
  });
});

test('B8: sorting gate (not summaries) governs deferral and topic/kind clash deferral', async t => {
  // Summaries has a keyed provider (openai), but Sorting is on unkeyed groq -> must NOT defer.
  const noGroq = fakeDecider({ keyed: p => p === 'openai' });
  const r1 = await rig(t, TRIP_RULES, noGroq.transport);
  const cur = (await r1.app().call('Settings/get', {})).ai.features;
  await r1.app().call('Settings/set', {
    opId: 'sum-openai',
    patch: { ai: { features: { ...cur, summaries: { provider: 'openai', model: 'gpt-5-mini' } } } },
  });
  await consentNow(r1.app());
  const rep1 = await sync(r1, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(rep1, 'T-trip'), []);
  assert.equal(statusOf(r1, 'T-trip').status, 'done');

  // A rule matching by `kind` (no topic) still defers a clashing fixed-field action until the decider answers.
  const kindFake = fakeDecider({ answer: { ...DECIDER_ANSWER, kind: 'school notices' } });
  const r2 = await rig(
    t,
    {
      'a-archive-school': { match: { sender: 'school.example' }, actions: [{ do: 'archive' }] },
      'z-pin-kind': { match: { kind: 'school notices' }, actions: [{ do: 'pin' }] },
    },
    kindFake.transport,
  );
  await consentNow(r2.app());
  const rep2 = await sync(r2, [
    ...aiSetup,
    school('m-trip', 'T-trip', 1, {
      from: { address: 'noreply@school.example', name: 'School Notices' },
    }),
  ]);
  assert.deepEqual(deferredOf(rep2, 'T-trip'), ['archive']);
  await runJobs(r2.app().services, r2.clock.now());
  const rep3 = await settled(r2);
  assert.equal(rep3.clashes.length, 1);
  assert.equal(statusOf(r2, 'T-trip').status, 'new');
  assert.equal(statusOf(r2, 'T-trip').bookmarked, false);
});

test('B8: >100 coarse historical backfill threads do not run rules via catchUpDecides, while genuine deferrals still unstick', async t => {
  const fake = fakeDecider();
  const r = await rig(
    t,
    {
      shop: { match: { sender: 'shop.example' }, actions: [{ do: 'archive' }] },
      ...TRIP_RULES,
    },
    fake.transport,
  );
  await consentNow(r.app());
  // 120 historical coarse backfill threads matching `shop` (archive): rules must NOT run on them.
  const historical = Array.from({ length: 120 }, (_, i) => shop(`bh-${i}`, `TB-${i}`, -1000 - i));
  r.app().services.store.commit({
    opId: 'coarse-backfill',
    origin: 'sync',
    step: 'backfill',
    changes: 'coarse',
    writes: [...aiSetup, ...historical],
  });
  await settled(r);
  // One genuinely deferred live thread, then flip ai_allowed = 0 on the account before backfill runs.
  const live = await sync(r, [school('m-live', 'T-live', 5)]);
  assert.deepEqual(deferredOf(live, 'T-live'), ['archive']);

  await r.app().call('Settings/set', { opId: 'ai-off', patch: { ai: { background: false } } });
  await runJobs(r.app().services, r.clock.now());
  await settled(r);

  assert.equal(statusOf(r, 'T-live').status, 'done', 'genuinely deferred live thread unstuck');
  const archivedHistorical = r
    .app()
    .services.store.read(
      q =>
        q.get<{ n: number }>(
          "SELECT count(*) AS n FROM thread_workflow w JOIN threads t ON t.id = w.thread_id WHERE t.remote_id LIKE 'TB-%' AND w.status = 'done'",
        )!.n,
    );
  assert.equal(archivedHistorical, 0, 'no coarse historical backfill thread had rules executed');
});

test('B8: multi-account isolation keeps account B deferred when account A falls back', async t => {
  const ACCT_B = 'acct-2';
  const fake = fakeDecider({
    answer: { ...DECIDER_ANSWER, topics: [{ topic: 'school trips', sure: true }] },
  });
  const r = await rig(t, TRIP_RULES, fake.transport);
  await consentNow(r.app());
  const setupB = [
    {
      ...accountWrite,
      id: ACCT_B,
      address: 'second@mail.example',
      aiAllowed: true,
      baselineDoneAt: 1,
    },
    {
      kind: 'folder',
      accountId: ACCT_B,
      remoteId: 'INBOX',
      name: 'Inbox',
      role: 'inbox',
      folderKind: 'system',
    },
  ];
  const first = await sync(r, [
    ...aiSetup,
    ...setupB,
    school('m-a', 'T-a', 1, { accountId: ACCOUNT }),
    school('m-b', 'T-b', 2, { accountId: ACCT_B }),
  ]);
  assert.deepEqual(deferredOf(first, 'T-a', ACCOUNT), ['archive']);
  assert.deepEqual(deferredOf(first, 'T-b', ACCT_B), ['archive']);

  // Enqueue B's decide job, turn AI off for account A only, and retouch deferred rules.
  assert.equal(queueDecide(r.app().services, ACCT_B, 'T-b'), true);
  r.app().services.store.commit({
    opId: 'acct-a-no-ai',
    origin: 'local',
    writes: [{ ...accountWrite, aiAllowed: false, baselineDoneAt: 1 }],
  });
  r.app().services.blocks!.retouchDeferred();
  await settled(r);

  assert.equal(statusOf(r, 'T-a', ACCOUNT).status, 'done', 'account A fell back immediately');
  assert.equal(statusOf(r, 'T-b', ACCT_B).status, 'new', 'account B stayed deferred');

  await runJobs(r.app().services, r.clock.now());
  const after = await settled(r);
  assert.equal(after.clashes.length, 1, 'account B clashed once its own decider answered');
  assert.equal(statusOf(r, 'T-b', ACCT_B).status, 'new');
});

test('B8: notify clashes with archive, snooze and markRead skip both sides', async t => {
  for (const other of [
    { do: 'archive' } as const,
    { do: 'snooze', days: 2 } as const,
    { do: 'markRead' } as const,
  ]) {
    await t.test(`notify + ${other.do}`, async st => {
      const r = await rig(st, {
        'a-notify': { match: { sender: 'shop.example' }, actions: [{ do: 'notify' }] },
        'b-other': { match: { sender: 'shop.example' }, actions: [other] },
      });
      const report = await sync(r, [
        { ...accountWrite, baselineDoneAt: r.clock.now() },
        ...folderWrites,
        shop('m-ship', 'T-ship', 1),
      ]);
      assert.equal(report.clashes.length, 1);
      assert.deepEqual(notificationsOf(r, 'm-ship'), []);
      const state = statusOf(r, 'T-ship');
      assert.equal(state.status, 'new');
      assert.equal(state.unread, 1);
    });
  }
});

test('B8: corrected thread uses newest live inbound message for notify/sender and excludes Trash/Spam', async t => {
  const r = await rig(t, {
    shop: { match: { sender: 'shop.example' }, actions: [{ do: 'notify' }] },
  });
  const spamFolder = {
    kind: 'folder',
    accountId: ACCOUNT,
    remoteId: 'SPAM',
    name: 'Spam',
    role: 'spam',
    folderKind: 'system',
  } as const;
  // Old email (>2 days old) from another sender; user corrects the thread so decided_from stays on m-old.
  await sync(r, [
    { ...accountWrite, baselineDoneAt: r.clock.now() },
    ...folderWrites,
    spamFolder,
    msg('m-old', 'T-corr', -3 * 24 * 60, {
      from: { address: 'old@other.example', name: 'Old Sender' },
    }),
  ]);
  await r.app().call('Record/correct', {
    opId: 'corr-1',
    conversationId: id('T-corr'),
    section: 'updates',
    treatment: 'full',
  });
  await settled(r);

  // Fresh inbound email from shop.example on the corrected thread must match and NOT fail OLD_FOR_BANNER.
  const fresh = await sync(r, [shop('m-fresh', 'T-corr', 1)]);
  assert.deepEqual(fresh.refused, []);
  assert.ok(opOf(fresh, 'T-corr', 'notify'));
  assert.deepEqual(notificationsOf(r, 'm-fresh'), ['pending']);

  // Newer Trash and Spam messages on the thread must be excluded and never trigger notify.
  await sync(r, [
    shop('m-trash', 'T-corr', 5, { folders: [{ folder: 'TRASH' }] }),
    shop('m-spam', 'T-corr', 6, { folders: [{ folder: 'SPAM' }] }),
  ]);
  assert.deepEqual(notificationsOf(r, 'm-trash'), []);
  assert.deepEqual(notificationsOf(r, 'm-spam'), []);

  // Normal thread with a Trash message also excludes it.
  await sync(r, [shop('m-bin-only', 'T-bin', 7, { folders: [{ folder: 'TRASH' }] })]);
  assert.deepEqual(notificationsOf(r, 'm-bin-only'), []);
});

test('B8: ruleNotify suppresses OS banners before baseline_done_at and fires once set', async t => {
  const r = await rig(t, {
    shop: { match: { sender: 'shop.example' }, actions: [{ do: 'notify' }] },
  });
  // Before baseline_done_at is set: no notification row.
  await sync(r, [accountWrite, ...folderWrites, shop('m-pre', 'T-pre', 1)]);
  assert.deepEqual(notificationsOf(r, 'm-pre'), []);

  // Once baseline_done_at is set: new mail gets its pending notification row.
  await sync(r, [{ ...accountWrite, baselineDoneAt: r.clock.now() }, shop('m-post', 'T-post', 2)]);
  assert.deepEqual(notificationsOf(r, 'm-post'), ['pending']);
});

test('B8: Operation/undo clears notify rule across restart, checks scope, and bounds notify meta', async t => {
  const r = await rig(t, {
    shop: { match: { sender: 'shop.example' }, actions: [{ do: 'notify' }] },
  });
  const report = await sync(r, [
    { ...accountWrite, baselineDoneAt: r.clock.now() },
    ...folderWrites,
    shop('m-ship', 'T-ship', 1),
  ]);
  const op = opOf(report, 'T-ship', 'notify');
  assert.deepEqual(notificationsOf(r, 'm-ship'), ['pending']);

  // Restart wipes in-memory Maps; Operation/undo must still resolve via durable meta.
  await r.restart();
  const readOnly = r.app().engine.connect({ kind: 'host', scopes: ['read'] });
  await assert.rejects(
    () => readOnly.call('Operation/undo', { opId: op, undoOpId: 'u-denied' }),
    (err: { type?: string }) => err?.type === 'forbidden',
  );
  readOnly.close();

  const receipt = await r.app().call('Operation/undo', { opId: op, undoOpId: 'u-notify' });
  assert.equal(receipt.opId, 'u-notify');
  assert.deepEqual(notificationsOf(r, 'm-ship'), []);

  // Replaying with the same undoOpId is idempotent; a second undo with a fresh id is notFound.
  const replay = await r.app().call('Operation/undo', { opId: op, undoOpId: 'u-notify' });
  assert.equal(replay.appliedState.seq, receipt.appliedState.seq);
  await assert.rejects(
    () => r.app().call('Operation/undo', { opId: op, undoOpId: 'u-notify-2' }),
    /no longer be undone/i,
  );

  // Durable meta entries stay bounded at NOTIFY_META_MAX.
  const seedWrites = Array.from({ length: NOTIFY_META_MAX }, (_, i) => ({
    kind: 'meta' as const,
    key: `rule.notify.old-${i}`,
    value: JSON.stringify({ accountId: ACCOUNT, remoteMessageId: `old-${i}`, at: i + 1 }),
  }));
  r.app().services.store.commit({ opId: 'seed-notify-meta', origin: 'system', writes: seedWrites });
  await sync(r, [shop('m-bound', 'T-bound', 5)]);
  const metaCount = r
    .app()
    .services.store.read(
      q =>
        q.get<{ n: number }>(
          "SELECT count(*) AS n FROM meta WHERE key >= 'rule.notify.' AND key < 'rule.notify/'",
        )!.n,
    );
  assert.equal(metaCount, NOTIFY_META_MAX);
});

test('B8: ruleQueue isolates a corrupt record row so healthy rows in the same batch still run', async t => {
  const r = await rig(t, {
    shop: { match: { sender: 'shop.example' }, actions: [{ do: 'archive' }] },
  });
  await sync(r, [...aiSetup, shop('m-bad', 'T-bad', 1), shop('m-good', 'T-good', 2)]);
  // Undo both archives, then corrupt T-bad's facts_json directly in SQLite and trigger a batch for both.
  const db = r.file.open();
  try {
    db.prepare(
      `UPDATE thread_workflow SET status = 'new' WHERE thread_id IN (SELECT id FROM threads WHERE remote_id IN ('T-bad', 'T-good'))`,
    ).run();
    db.prepare(
      `UPDATE thread_record SET facts_json = '{not-json' WHERE thread_id = (SELECT id FROM threads WHERE remote_id = 'T-bad')`,
    ).run();
  } finally {
    db.close();
  }
  await sync(r, [shop('m-bad-2', 'T-bad', 3), shop('m-good-2', 'T-good', 4)]);
  assert.equal(statusOf(r, 'T-good').status, 'done', 'healthy thread still archived');
});

test('B8: an unexpected throw in runDecides settles claimed rows out of running and unsticks deferred rules', async t => {
  let boom = false;
  const base = fakeDecider();
  const transport: AiTransport = {
    ...base.transport,
    keySource: provider => {
      if (boom) throw new Error('unexpected transport failure');
      return base.transport.keySource(provider);
    },
  };
  const r = await rig(t, TRIP_RULES, transport);
  await consentNow(r.app());
  const first = await sync(r, [...aiSetup, school('m-trip', 'T-trip', 1)]);
  assert.deepEqual(deferredOf(first, 'T-trip'), ['archive']);
  assert.equal(queueDecide(r.app().services, ACCOUNT, 'T-trip'), true);

  boom = true;
  await runJobs(r.app().services, r.clock.now());
  boom = false;
  const second = await settled(r);
  const job = r
    .app()
    .services.store.read(q =>
      q.get<{ state: string }>("SELECT state FROM jobs WHERE kind = 'decide'"),
    );
  assert.equal(job?.state, 'failed', 'claimed decide row is settled out of running');
  assert.ok(opOf(second, 'T-trip', 'archive'));
  assert.equal(statusOf(r, 'T-trip').status, 'done');
});
