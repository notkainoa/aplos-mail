import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type StorePort } from '../../src/store';
import { laneExtensions } from '../../src/index';
import { compileBlocks, type CompiledBlocks } from '../../src/blocks/resolve';
import { DEFAULT_DECIDER_CONFIG, memoryUsage, type DeciderConfig } from '../../src/ai/decider';
import type { AiChatRequest, AiChatTurn } from '../../src/ports/ai';
import type { LaneInput } from '../../src/ports/content';
import type { RecordWrite } from '../../src/ai/record';
import { blocksRedo, type RedoDeps, type SlowSource } from '../../src/ai/impl/redo';
import { blocks, DEFAULT_SECTIONS, loaded } from '../blocks/resolve/fixtures';
import { ACCOUNT, T0, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';

/* The two-speed redo when block files change (RETHINK.md Part 3 item 33; plans/next/04-record.md Part C). */

const DAY = 86_400_000;
const NOW = T0 + 20 * DAY;
const SHOP = 'news@shop.example';
const TOPIC = 'soccer team';
const CHESS = 'chess club';

function withStore(fn: (store: StorePort) => Promise<void>) {
  const file = tempDb();
  const store = openStore(file.open(), { now: () => NOW, extensions: laneExtensions() });
  store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  return fn(store).finally(() => {
    store.close();
    file.cleanup();
  });
}

const newsletter = (thread: string, daysOld: number) =>
  msg(`m-${thread}`, thread, (20 - daysOld) * 1440, {
    from: { address: SHOP, name: 'Shop' },
    subject: 'The weekly digest',
    hdr: { bulk: true, list: true },
  });

function seed(store: StorePort, threads: Record<string, number>) {
  const writes = Object.entries(threads).map(([t, age]) => newsletter(t, age));
  store.commit({ opId: `seed-${Object.keys(threads).join()}`, origin: 'sync', writes });
}

type Parts = Parameters<typeof blocks>[0];
const compile = (extra: Parts['sections'] = [], treatments: Parts['treatments'] = []) =>
  compileBlocks(
    blocks({
      home: [...extra.map(s => s.name), ...DEFAULT_SECTIONS.map(s => s.name)],
      sections: [...extra, ...DEFAULT_SECTIONS],
      treatments,
    }),
  );
const SENDER_SECTION = compile([loaded('shop', { match: { sender: 'shop.example' } }, 'yours')]);
const TOPIC_SECTION = compile([loaded('soccer', { match: { topic: TOPIC } }, 'yours')]);

const sectionOf = (store: StorePort, thread: string) =>
  store.read(q =>
    q.get<{ section: string; decided_by: string; treatment: string; topics_json: string | null }>(
      'SELECT r.section, r.decided_by, r.treatment, r.topics_json FROM thread_record r JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = ?',
      thread,
    ),
  );
const count = (store: StorePort, table: string) =>
  store.read(q => Number(q.get(`SELECT count(*) AS n FROM ${table}`)?.n));

function fakeTransport(over: Record<string, unknown> = {}) {
  const calls: AiChatRequest[] = [];
  return {
    calls,
    keySource: () => 'env' as const,
    async chat(req: AiChatRequest): Promise<AiChatTurn> {
      calls.push(req);
      const answer = {
        id: '1',
        job: 'read',
        confidence: 0.95,
        sure: true,
        kind: 'club newsletter',
        why: 'It is the club newsletter.',
        short: 'Practice moves to Saturday.',
        topics: [
          { topic: TOPIC, sure: true },
          { topic: CHESS, sure: true },
        ],
        ...over,
      };
      return {
        content: JSON.stringify({ results: [answer] }),
        toolCalls: [],
        usage: { prompt: 1000, completion: 200 },
      };
    },
  };
}

type MessageOver = Partial<LaneInput['message']>;

function laneInputOf(over: MessageOver = {}): LaneInput {
  return {
    message: {
      from: { address: SHOP, name: 'Shop' },
      to: [{ address: 'owner@mail.example' }],
      cc: [],
      subject: 'The weekly digest',
      date: NOW,
      list: { listId: 'digest.shop.example', listUnsubscribe: '<https://shop.example/u>' },
      flags: { seen: false, flagged: false, draft: false, fromMe: false },
      roles: ['inbox'],
      ...over,
    },
    self: ['owner@mail.example'],
    knownCorrespondent: false,
    userReplied: false,
    userEndedThread: false,
    text: 'Practice for the soccer team moves to Saturday.',
  };
}

function fakeSource(over: MessageOver = {}) {
  const asked: string[] = [];
  const source: SlowSource = {
    item(accountId, remoteThreadId) {
      asked.push(remoteThreadId);
      const input = laneInputOf(over);
      const newest = { remoteId: `m-${remoteThreadId}`, text: input.text ?? '' };
      return { accountId, remoteThreadId, newest, input };
    },
  };
  return { asked, source };
}

function aiDeps(
  store: StorePort,
  cap = { enabled: false, tokens: 0 },
  over = {},
  message: MessageOver = {},
) {
  const transport = fakeTransport(over);
  const { asked, source } = fakeSource(message);
  let day = 0;
  const config: DeciderConfig = { ...DEFAULT_DECIDER_CONFIG, batchSize: 1, dailyCap: cap };
  const decider = { transport, usage: memoryUsage(), now: () => NOW + day * DAY };
  const deps: RedoDeps = { store, now: () => NOW, slow: { config, decider, source } };
  const nextDay = () => {
    day += 1;
  };
  return { deps, transport, asked, nextDay };
}

const correct = (store: StorePort, thread: string) =>
  store.commit({
    opId: `correct-${thread}`,
    origin: 'local',
    writes: [
      {
        kind: 'correction',
        accountId: ACCOUNT,
        remoteThreadId: thread,
        job: 'other',
        section: 'everythingElse',
        treatment: 'full',
      },
    ],
  });

test('a sender section added moves its mail at once, with no model', () =>
  withStore(async store => {
    seed(store, { t1: 1, t2: 30 });
    const before = sectionOf(store, 't1')?.section;
    const transport = fakeTransport();
    const redo = blocksRedo({ store, now: () => NOW });
    const report = await redo.onBlocksChanged(SENDER_SECTION);
    assert.notEqual(before, 'shop');
    assert.equal(sectionOf(store, 't1')?.section, 'shop');
    assert.equal(sectionOf(store, 't2')?.section, 'shop');
    assert.equal(sectionOf(store, 't1')?.decided_by, 'facts');
    assert.deepEqual(report, { moved: 2, decided: 0, left: 0 });
    assert.equal(transport.calls.length, 0);
  }));

test('with AI off, a topic section queues nothing', () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    const report = await blocksRedo({ store, now: () => NOW }).onBlocksChanged(TOPIC_SECTION);
    assert.deepEqual(report, { moved: 0, decided: 0, left: 0 });
  }));

test('a topic section queues only the last two weeks, through the decider', () =>
  withStore(async store => {
    seed(store, { recent: 1, edge: 13, old: 15, older: 60 });
    const { deps, transport, asked } = aiDeps(store);
    const report = await blocksRedo(deps).onBlocksChanged(TOPIC_SECTION);
    assert.deepEqual(asked.sort(), ['edge', 'recent']);
    assert.equal(transport.calls.length, 2);
    assert.deepEqual(report, { moved: 0, decided: 2, left: 0 });
    assert.equal(sectionOf(store, 'recent')?.section, 'soccer');
    assert.equal(sectionOf(store, 'recent')?.decided_by, 'decisions');
    assert.notEqual(sectionOf(store, 'old')?.section, 'soccer');
  }));

test('the daily cap stops the slow queue, and the next day drains it', () =>
  withStore(async store => {
    seed(store, { a: 1, b: 2, c: 3 });
    const { deps, transport, nextDay } = aiDeps(store, { enabled: true, tokens: 1000 });
    const redo = blocksRedo(deps);
    assert.deepEqual(await redo.onBlocksChanged(TOPIC_SECTION), { moved: 0, decided: 1, left: 2 });
    assert.equal(transport.calls.length, 1);
    assert.deepEqual(await redo.resume(), { moved: 0, decided: 0, left: 2 });
    assert.equal(transport.calls.length, 1);
    nextDay();
    assert.deepEqual(await redo.resume(), { moved: 0, decided: 1, left: 1 });
  }));

test('corrections stay: not moved and not queued', () =>
  withStore(async store => {
    seed(store, { t1: 1, t2: 1 });
    correct(store, 't1');
    const { deps, asked } = aiDeps(store);
    const redo = blocksRedo(deps);
    await redo.onBlocksChanged(SENDER_SECTION);
    await redo.onBlocksChanged(TOPIC_SECTION);
    const { section, decided_by } = sectionOf(store, 't1') ?? {};
    assert.deepEqual({ section, decided_by }, { section: 'everythingElse', decided_by: 'you' });
    assert.deepEqual(asked, ['t2']);
  }));

test('a re-run with the same blocks is idempotent', () =>
  withStore(async store => {
    seed(store, { t1: 1, t2: 2 });
    const { deps, transport } = aiDeps(store);
    const redo = blocksRedo(deps);
    await redo.onBlocksChanged(SENDER_SECTION);
    await redo.onBlocksChanged(TOPIC_SECTION);
    const history = count(store, 'thread_record_history');
    const commits = count(store, 'commits');
    const calls = transport.calls.length;
    assert.deepEqual(await redo.onBlocksChanged(TOPIC_SECTION), { moved: 0, decided: 0, left: 0 });
    assert.equal(count(store, 'thread_record_history'), history);
    assert.equal(count(store, 'commits'), commits);
    assert.equal(transport.calls.length, calls);
  }));

const BIG = 50_000;
const RECENT = 1_000;

/** 50,000 conversations written straight to a migrated `mail.db`: through `store.commit` the seeding alone is slow. */
function seedBig(file: ReturnType<typeof tempDb>) {
  const db = file.open();
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${BIG})
    INSERT INTO threads(id, account_id, remote_id, last_date, msg_count, unread_count, flagged, has_attach, rev)
    SELECT i, '${ACCOUNT}', 'big-' || i, ${NOW}, 1, 1, 0, 0, 1 FROM n`);
  db.exec(`INSERT INTO messages(id, account_id, thread_id, remote_id, from_addr, date, internal_date, first_seen_seq, rev)
    SELECT id, account_id, id, 'mb-' || id,
      CASE WHEN id % 2 = 0 THEN '${SHOP}' ELSE 'news@other.example' END,
      CASE WHEN id <= ${RECENT} THEN ${NOW - DAY} ELSE ${NOW - 60 * DAY} END,
      ${NOW - DAY}, 1, 1 FROM threads`);
  db.exec(`INSERT INTO thread_record(thread_id, account_id, decided_from, job, section, treatment, why, sure, decided_by,
      decided_at)
    SELECT id, account_id, 'mb-' || id, 'read', 'newsletters', 'full', 'It is a newsletter.', 1, 'facts', ${NOW}
    FROM threads`);
  db.close();
}

test('50,000 conversations: the fast speed and the slow queue', async () => {
  const file = tempDb();
  openStore(file.open(), { now: () => NOW, extensions: laneExtensions() }).close();
  const setup = openStore(file.open(), { now: () => NOW, extensions: laneExtensions() });
  setup.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
  setup.close();
  seedBig(file);
  const store = openStore(file.open(), { now: () => NOW, extensions: laneExtensions() });
  try {
    const { deps, transport } = aiDeps(store, { enabled: true, tokens: 0 });
    const both: CompiledBlocks = compile([
      loaded('shop', { match: { sender: 'shop.example' } }, 'yours'),
      loaded('soccer', { match: { topic: TOPIC } }, 'yours'),
    ]);
    const started = performance.now();
    const report = await blocksRedo(deps).onBlocksChanged(both);
    const fast = performance.now() - started;
    const again = performance.now();
    const rerun = await blocksRedo({ store, now: () => NOW }).onBlocksChanged(both);
    const idle = performance.now() - again;
    console.log(
      `50,000 conversations: fast speed ${fast.toFixed(0)} ms, re-run ${idle.toFixed(0)} ms`,
    );
    assert.equal(report.moved, BIG / 2);
    assert.equal(report.left, RECENT);
    assert.equal(transport.calls.length, 0);
    assert.equal(rerun.moved, 0);
    assert.ok(fast < 30_000, `fast speed took ${fast} ms`);
  } finally {
    store.close();
    file.cleanup();
  }
});

test('blocks changed and changed back move the mail back', () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    const redo = blocksRedo({ store, now: () => NOW });
    const other = compile([loaded('offers', { match: { sender: 'shop.example' } }, 'yours')]);
    await redo.onBlocksChanged(SENDER_SECTION);
    await redo.onBlocksChanged(other);
    assert.equal(sectionOf(store, 't1')?.section, 'offers');
    assert.equal((await redo.onBlocksChanged(SENDER_SECTION)).moved, 1);
    assert.equal(sectionOf(store, 't1')?.section, 'shop');
  }));

test('a second topic keeps the first topic match', () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    const { deps } = aiDeps(store);
    const redo = blocksRedo(deps);
    await redo.onBlocksChanged(TOPIC_SECTION);
    const both = compile([
      loaded('soccer', { match: { topic: TOPIC } }, 'yours'),
      loaded('chess', { match: { topic: CHESS } }, 'yours'),
    ]);
    assert.equal((await redo.onBlocksChanged(both)).decided, 1);
    const row = sectionOf(store, 't1');
    assert.equal(row?.section, 'soccer');
    assert.deepEqual(
      JSON.parse(row?.topics_json ?? '[]')
        .map((t: { topic: string }) => t.topic)
        .sort(),
      [CHESS, TOPIC],
    );
  }));

test('a topic treatment is applied once the model checks the topic', () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    const { deps } = aiDeps(store);
    const line = compile([], [loaded('soccerLine', { match: { topic: TOPIC }, shape: 'line' })]);
    assert.equal((await blocksRedo(deps).onBlocksChanged(line)).decided, 1);
    assert.equal(sectionOf(store, 't1')?.treatment, 'line');
  }));

test('an unsure model keeps the email in full, whatever the blocks say', () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    // Machine mail the plain facts are unsure of (no list headers, the updates tab), so the model's doubt holds.
    const updates: MessageOver = { list: {}, roles: ['inbox', 'category.updates'] };
    const { deps } = aiDeps(store, undefined, { sure: false, confidence: 0.3 }, updates);
    const hide = compile([], [loaded('hideSoccer', { match: { topic: TOPIC }, shape: 'hidden' })]);
    assert.equal((await blocksRedo(deps).onBlocksChanged(hide)).decided, 1);
    assert.equal(sectionOf(store, 't1')?.treatment, 'full');
  }));

function seedBrief(store: StorePort) {
  const brief: RecordWrite = {
    kind: 'record',
    accountId: ACCOUNT,
    remoteThreadId: 't1',
    decidedFrom: 'm-t1',
    job: 'read',
    mailKind: null,
    section: 'newsletters',
    treatment: 'brief',
    short: 'Practice moves to Saturday.',
    facts: [{ name: 'day', value: 'Saturday' }],
    why: 'The model read it.',
    topics: null,
    confidence: 0.95,
    sure: true,
    decidedBy: 'decisions',
    model: 'fake',
  };
  store.commit({ opId: 'brief', origin: 'system', writes: [brief] });
}

test('a topic that does not match leaves the brief the record had', () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    seedBrief(store);
    const { deps } = aiDeps(store, undefined, { facts: { day: 'Saturday' } });
    const blocksNow = compile(
      [],
      [
        loaded('readBrief', { match: { job: 'read' }, shape: 'brief', facts: ['day'] }),
        loaded('gardenFull', { match: { topic: 'garden club' }, shape: 'full' }, 'yours'),
      ],
    );
    assert.equal((await blocksRedo(deps).onBlocksChanged(blocksNow)).decided, 1);
    assert.equal(sectionOf(store, 't1')?.treatment, 'brief');
  }));

test('a topic line is kept even when the answer lacks the facts the old brief had', () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    seedBrief(store);
    const { deps } = aiDeps(store);
    const blocksNow = compile(
      [],
      [
        loaded('soccerLine', { match: { topic: TOPIC }, shape: 'line' }, 'yours'),
        loaded('readBrief', { match: { job: 'read' }, shape: 'brief', facts: ['day'] }),
      ],
    );
    assert.equal((await blocksRedo(deps).onBlocksChanged(blocksNow)).decided, 1);
    assert.equal(sectionOf(store, 't1')?.treatment, 'line');
  }));

test("an unmatched topic brief's facts do not drop the facts the old brief needs", () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    seedBrief(store);
    const { deps } = aiDeps(store, undefined, { facts: { team: 'soccer team' } });
    const blocksNow = compile(
      [],
      [
        loaded(
          'gardenBrief',
          { match: { topic: 'garden club' }, shape: 'brief', facts: ['team'] },
          'yours',
        ),
        loaded('readBrief', { match: { job: 'read' }, shape: 'brief', facts: ['day'] }),
      ],
    );
    assert.equal((await blocksRedo(deps).onBlocksChanged(blocksNow)).decided, 1);
    const facts = store.read(q =>
      q.get<{ facts_json: string }>('SELECT facts_json FROM thread_record'),
    );
    assert.equal(sectionOf(store, 't1')?.treatment, 'brief');
    assert.match(facts?.facts_json ?? '', /Saturday/);
  }));

test('a redo that newer blocks took over writes nothing more', () =>
  withStore(async store => {
    seed(store, { recent: 1, edge: 13 });
    const { deps, transport } = aiDeps(store);
    const source = deps.slow!.source;
    let live = true;
    const superseded: SlowSource = {
      current: () => live,
      item(accountId, remoteThreadId) {
        live = false;
        return source.item(accountId, remoteThreadId);
      },
    };
    const report = await blocksRedo({
      ...deps,
      slow: { ...deps.slow!, source: superseded },
    }).onBlocksChanged(TOPIC_SECTION);
    assert.equal(transport.calls.length, 1);
    assert.deepEqual(report, { moved: 0, decided: 0, left: 1 });
    assert.notEqual(sectionOf(store, 'recent')?.section, 'soccer');
    assert.notEqual(sectionOf(store, 'edge')?.section, 'soccer');
  }));

test('a conversation needing its topic and its short version is asked once, and keeps its topic match', () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    const { deps, transport } = aiDeps(store);
    const both = compile(
      [loaded('soccer', { match: { topic: TOPIC } }, 'yours')],
      [loaded('shopLine', { match: { sender: 'shop.example' }, shape: 'line' }, 'yours')],
    );
    const report = await blocksRedo(deps).onBlocksChanged(both);
    assert.equal(transport.calls.length, 1);
    assert.equal(report.decided, 1);
    const row = sectionOf(store, 't1');
    assert.equal(row?.section, 'soccer');
    assert.equal(row?.treatment, 'line');
    assert.ok(
      JSON.parse(row?.topics_json ?? '[]').some((t: { topic: string }) => t.topic === TOPIC),
    );
  }));

test("a sender line keeps its short version when a higher topic treatment's topic does not match", () =>
  withStore(async store => {
    seed(store, { t1: 1 });
    const { deps, transport } = aiDeps(store, undefined, { topics: [] });
    const both = compile(
      [],
      [
        loaded('soccerFull', { match: { topic: TOPIC }, shape: 'full' }, 'yours'),
        loaded('shopLine', { match: { sender: 'shop.example' }, shape: 'line' }, 'yours'),
      ],
    );
    await blocksRedo(deps).onBlocksChanged(both);
    assert.equal(transport.calls.length, 1);
    assert.equal(sectionOf(store, 't1')?.treatment, 'line');
    assert.equal(transport.calls.length, 1);
    assert.equal(sectionOf(store, 't1')?.treatment, 'line');
  }));
