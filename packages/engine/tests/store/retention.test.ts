import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  CAP_LOW_WATERMARK_RATIO,
  FIRST_PASS_MS,
  PASS_EVERY_MS,
  RESTAMP_MS,
  retainBodies,
  type RetentionOptions,
} from '../../src/store/retention';
import { defaultSettings, withDefaults } from '../../src/runtime/settings';
import { ACCOUNT, PLAIN, mailWorld, type World, type WorldOptions } from '../mail/harness';
import { msg, T0 } from './helpers';

// Body retention (ARCH 3.6): text older than the window is dropped unless opened, starred or unread, everything under
// the size cap, and drafts, local-only mail and unindexed mail are never dropped. A dropped body comes back on open.

const DAY = 86_400_000;

async function withWorld(fn: (w: World) => Promise<void>, options?: WorldOptions) {
  const world = await mailWorld(options);
  try {
    await fn(world);
  } finally {
    await world.cleanup();
  }
}

let pauses = 0;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const pause = () => {
  pauses++;
  return tick();
};
const run = (w: World, options: RetentionOptions = {}) =>
  retainBodies(w.engine.services, { pause, ...options });

/** Seeds old mail of every kind, each with a body, then moves the clock 100 days on. */
async function seedOld(w: World) {
  const seen = { seen: true, flagged: false, draft: false, fromMe: false };
  const old = [
    msg('old-read', 'to1', 10, { flags: seen }),
    msg('old-read-2', 'to2', 11, { flags: seen }),
    msg('old-unread', 'to3', 12),
    msg('old-starred', 'to4', 13, { flags: { ...seen, flagged: true } }),
    msg('old-opened', 'to5', 14, { flags: seen }),
    msg('old-draft', 'to6', 15, { flags: { ...seen, draft: true } }),
  ];
  w.store.commit({
    opId: 'old',
    origin: 'sync',
    writes: [
      ...old,
      ...old.map(m => ({
        kind: 'body' as const,
        accountId: ACCOUNT,
        remoteId: m.remoteId,
        body: PLAIN,
      })),
    ],
  });
  // Mail written on this Mac (a message this device made that the provider has not echoed yet).
  w.store.commit({
    opId: 'local',
    origin: 'local',
    writes: [
      msg('old-local', 'to7', 16, { flags: seen }),
      { kind: 'body', accountId: ACCOUNT, remoteId: 'old-local', body: PLAIN },
    ],
  });
  w.clock.advance(100 * DAY);
  await tick();
  await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:to5` });
  w.clock.advance(60_000);
  // Recent read mail, inside the window.
  const now = w.clock.now();
  w.store.commit({
    opId: 'recent',
    origin: 'sync',
    writes: [
      msg('new-read', 'tn1', 0, { flags: seen, date: now - DAY, internalDate: now - DAY }),
      { kind: 'body', accountId: ACCOUNT, remoteId: 'new-read', body: PLAIN },
    ],
  });
}

const stored = (w: World) =>
  w.store
    .read(q =>
      q.all<{ remote_id: string }>(
        'SELECT m.remote_id FROM bodies b JOIN messages m ON m.id = b.message_id ORDER BY m.remote_id',
      ),
    )
    .map(r => r.remote_id);

const bodyState = async (w: World, remoteId: string) =>
  (
    (await w.windowA.call('Message/get', { ids: [`${ACCOUNT}:${remoteId}`] })) as {
      list: { bodyState: string }[];
    }
  ).list[0].bodyState;

/** Twenty read messages with 200 KB bodies each, so dropping them frees whole pages. */
function seedBig(w: World) {
  const seen = { seen: true, flagged: false, draft: false, fromMe: false };
  const big = { text: 'x'.repeat(200_000), cidMap: {} };
  w.store.commit({
    opId: 'big',
    origin: 'sync',
    writes: Array.from({ length: 20 }, (_, i) => [
      msg(`big-${i}`, `tb${i}`, i, { flags: seen }),
      { kind: 'body' as const, accountId: ACCOUNT, remoteId: `big-${i}`, body: big },
    ]).flat(),
  });
}

const freelist = (w: World) =>
  w.store.read(q => q.get<{ freelist_count: number }>('PRAGMA freelist_count')!.freelist_count);

const bodyBytes = (w: World) =>
  w.store.read(
    q => q.get<{ n: number }>('SELECT COALESCE(SUM(length(data)), 0) AS n FROM bodies')!.n,
  );

const ftsHits = (w: World, match: string) =>
  w.store
    .read(q =>
      q.all<{ remote_id: string }>(
        `SELECT m.remote_id FROM messages_fts f JOIN messages m ON m.id = f.rowid
          WHERE messages_fts MATCH ? ORDER BY m.remote_id`,
        match,
      ),
    )
    .map(r => r.remote_id);

const ftsRowCount = (w: World) =>
  w.store.read(q => q.get<{ n: number }>('SELECT count(*) AS n FROM messages_fts_docsize')!.n);

/** Deterministic incompressible body text so each seeded body has a predictable, non-trivial stored size. */
function variedBody(size: number) {
  let state = 0x12345678;
  let text = '';
  for (let i = 0; i < size; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    text += String.fromCharCode(33 + (state % 90));
  }
  return { text, cidMap: {} };
}

describe('body retention', () => {
  it('drops old read text and keeps opened, starred, unread, draft, local and recent mail', () =>
    withWorld(async w => {
      await seedOld(w);
      const before = stored(w);
      assert.ok(before.includes('old-read') && before.includes('old-local'));
      const result = await run(w);
      assert.equal(result.byAge, 2);
      assert.equal(result.byCap, 0);
      const after = stored(w);
      assert.deepEqual(
        before.filter(id => !after.includes(id)),
        ['old-read', 'old-read-2'],
      );
      for (const kept of [
        'old-unread',
        'old-starred',
        'old-opened',
        'old-draft',
        'old-local',
        'new-read',
      ])
        assert.ok(after.includes(kept), `${kept} keeps its text`);
      assert.equal(await bodyState(w, 'old-read'), 'evicted');
      assert.equal(await bodyState(w, 'old-opened'), 'present');
      // Metadata and search stay: the subject and snippet are still there and the row is still indexed.
      const row = w.store.read(q =>
        q.get<{ subject: string; snippet: string; parts: number }>(
          "SELECT subject, snippet, parts FROM messages WHERE remote_id = 'old-read'",
        ),
      );
      assert.equal(row?.subject, 'Subject to1');
      assert.equal(row?.snippet, 'Snippet old-read');
      assert.ok(row!.parts & 8, 'still in the search index');
      assert.ok(row!.parts & 32, 'marked evicted');
      // Idempotent: a second pass finds nothing.
      const again = await run(w);
      assert.equal(again.byAge + again.byCap, 0);
    }));

  it('keeps text search has not indexed yet', () =>
    withWorld(async w => {
      await seedOld(w);
      w.rawSql("UPDATE messages SET parts = parts & ~8 WHERE remote_id = 'old-read'");
      const result = await run(w);
      assert.equal(result.byAge, 1);
      assert.ok(stored(w).includes('old-read'));
    }));

  it('never runs while an account is backfilling', () =>
    withWorld(async w => {
      await seedOld(w);
      w.setAccountStatus({ status: { state: 'backfilling', done: 10 } });
      const result = await run(w);
      assert.equal(result.skipped, 'backfill');
      assert.ok(stored(w).includes('old-read'));
    }));

  it('keeps the window the owner set', () =>
    withWorld(async w => {
      await seedOld(w);
      w.store.commit({
        opId: 'days',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { bodyDays: 365 } } }],
      });
      const result = await run(w);
      assert.equal(result.byAge, 0);
      assert.ok(stored(w).includes('old-read'));
    }));

  it('holds the size cap: unmarked first, then least recently read, never drafts or local mail', () =>
    withWorld(async w => {
      await seedOld(w);
      const sizes = new Map(
        w.store
          .read(q =>
            q.all<{ remote_id: string; size: number }>(
              'SELECT m.remote_id, length(b.data) AS size FROM bodies b JOIN messages m ON m.id = b.message_id',
            ),
          )
          .map(r => [r.remote_id, r.size]),
      );
      const total = [...sizes.values()].reduce((a, b) => a + b, 0);
      // Leave room for about two bodies beyond the draft and the local message.
      const cap = sizes.get('old-draft')! + sizes.get('old-local')! + 2 * sizes.get('new-read')!;
      assert.ok(cap < total);
      w.store.commit({
        opId: 'cap',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: cap } } }],
      });
      pauses = 0;
      const result = await run(w, { evictBatch: 1 });
      assert.equal(result.byAge, 2);
      assert.ok(result.byCap > 0);
      // One pause per scan step and per commit, at the least: the pass never runs long without yielding.
      assert.ok(pauses >= result.byAge + result.byCap + 1);
      const left = stored(w);
      const bytes = left.reduce((sum, id) => sum + sizes.get(id)!, 0);
      assert.ok(bytes <= cap, `${bytes} bytes left under the ${cap} byte cap`);
      assert.ok(left.includes('old-draft') && left.includes('old-local'));
      // The opened message was read most recently of the marked ones; unread and starred mail went before it.
      assert.ok(left.includes('old-opened'), `kept: ${left.join(', ')}`);
    }));

  it('a message opened while the pass runs keeps its text', () =>
    withWorld(async w => {
      await seedOld(w);
      let opened = false;
      const result = await run(w, {
        pause: async () => {
          if (!opened) {
            opened = true;
            await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:to1` });
          }
          await tick();
        },
      });
      assert.equal(result.byAge, 1);
      assert.ok(stored(w).includes('old-read'));
    }));

  it('fetches dropped text again from the provider when the message is opened', () =>
    withWorld(async w => {
      await seedOld(w);
      await run(w);
      assert.equal(await bodyState(w, 'old-read'), 'evicted');
      w.remote.clear();
      w.remote.set('old-read', PLAIN);
      const opened = w.calls.opened.length;
      const body = (await w.windowA.call('MessageBody/get', {
        messageId: `${ACCOUNT}:old-read`,
      })) as { text: string };
      assert.equal(body.text, PLAIN.text);
      assert.equal(w.calls.opened.length, opened + 1, 'one provider read');
      assert.equal(await bodyState(w, 'old-read'), 'present');
      const parts = w.store.read(
        q =>
          q.get<{ parts: number }>("SELECT parts FROM messages WHERE remote_id = 'old-read'")!
            .parts,
      );
      assert.equal(parts & 32, 0, 'no longer marked evicted');
    }));

  it('hands freed pages back to the disk', () =>
    withWorld(async w => {
      seedBig(w);
      w.clock.advance(100 * DAY);
      await tick();
      const pages = () =>
        w.store.read(q => q.get<{ page_count: number }>('PRAGMA page_count')!.page_count);
      const before = pages();
      const result = await run(w);
      assert.equal(result.byAge, 20);
      assert.ok(result.vacuumSteps >= 1);
      assert.ok(pages() < before - 500, `${before} -> ${pages()} pages`);
      assert.equal(freelist(w), 0);
    }));
  it('stops handing pages back when the file cannot give them (no incremental auto_vacuum)', () =>
    withWorld(
      async w => {
        assert.equal(
          w.store.read(q => q.get<{ auto_vacuum: number }>('PRAGMA auto_vacuum')!.auto_vacuum),
          0,
          'the file was made without auto_vacuum',
        );
        seedBig(w);
        w.clock.advance(100 * DAY);
        await tick();
        // A guard, so a regression fails the test instead of hanging it.
        const guard = new AbortController();
        let steps = 0;
        const result = await run(w, {
          signal: guard.signal,
          pause: () => {
            if (++steps > 500) guard.abort();
            return tick();
          },
        });
        assert.equal(guard.signal.aborted, false, 'the pass ended by itself');
        assert.equal(result.byAge, 20);
        assert.equal(result.vacuumSteps, 1, 'one step freed nothing, so it stopped');
        assert.ok(freelist(w) > 0, 'the free pages stay in the file, reused by later writes');
      },
      {
        // An older opener: the file and a table exist before the store opens it, so its auto_vacuum pragma is a no-op.
        prepare: path => {
          const db = new DatabaseSync(path);
          db.exec('CREATE TABLE made_before(x)');
          db.close();
        },
      },
    ));

  it('a re-open writes nothing; a re-open a day later moves the stamp', () =>
    withWorld(async w => {
      await seedOld(w);
      w.remote.clear(); // the fake provider's open commits nothing, so every commit counted here is the stamp's
      const thread = { threadId: `${ACCOUNT}:to5` };
      const commits = () =>
        w.store.read(q => q.get<{ n: number }>('SELECT count(*) AS n FROM commits')!.n);
      const stamp = () =>
        w.store.read(
          q =>
            q.get<{ at: number }>(
              "SELECT last_read_at AS at FROM messages WHERE remote_id = 'old-opened'",
            )!.at,
        );
      const first = stamp();
      const before = { commits: commits(), seq: w.store.seq() };
      await w.windowA.call('Thread/open', thread);
      await w.windowA.call('Thread/open', thread);
      assert.deepEqual(
        { commits: commits(), seq: w.store.seq() },
        before,
        'no commit, no change row',
      );
      assert.equal(stamp(), first);
      w.clock.advance(RESTAMP_MS + 1);
      await w.windowA.call('Thread/open', thread);
      assert.equal(commits(), before.commits + 1);
      assert.equal(w.store.seq(), before.seq, 'still no change row: no window reads the stamp');
      assert.equal(stamp(), w.clock.now());
    }));

  it('size-cap hysteresis: stays quiet between low watermark and cap, then evicts down to the low watermark', () =>
    withWorld(async w => {
      const seen = { seen: true, flagged: false, draft: false, fromMe: false };
      const body = variedBody(1000);
      const base = bodyBytes(w);
      const now = w.clock.now();
      w.store.commit({
        opId: 'hys-init',
        origin: 'sync',
        writes: Array.from({ length: 8 }, (_, i) => [
          msg(`hys-${i}`, `thys-${i}`, i, {
            flags: seen,
            date: now - DAY,
            internalDate: now - DAY,
          }),
          { kind: 'body' as const, accountId: ACCOUNT, remoteId: `hys-${i}`, body },
        ]).flat(),
      });
      const each = w.store.read(
        q =>
          q.get<{ n: number }>(
            "SELECT length(b.data) AS n FROM bodies b JOIN messages m ON m.id = b.message_id WHERE m.remote_id = 'hys-0'",
          )!.n,
      );
      const total8 = bodyBytes(w);
      assert.equal(total8, base + 8 * each);
      const cap = total8 + Math.floor(each / 2);
      const lowWatermark = Math.floor(cap * CAP_LOW_WATERMARK_RATIO);
      assert.ok(lowWatermark < total8 && total8 <= cap, 'starts in the hysteresis band');
      w.store.commit({
        opId: 'hys-cap',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: cap } } }],
      });
      // Between low watermark and cap: zero evictions.
      const quiet = await run(w);
      assert.equal(quiet.byAge, 0);
      assert.equal(quiet.byCap, 0);
      assert.equal(bodyBytes(w), total8);
      // One more body pushes total over cap: evicts down to <= lowWatermark (87.5% of cap).
      w.store.commit({
        opId: 'hys-over',
        origin: 'sync',
        writes: [
          msg('hys-8', 'thys-8', 8, { flags: seen, date: now, internalDate: now }),
          { kind: 'body', accountId: ACCOUNT, remoteId: 'hys-8', body },
        ],
      });
      assert.ok(bodyBytes(w) > cap);
      const trimmed = await run(w);
      assert.equal(trimmed.byAge, 0);
      assert.ok(trimmed.byCap >= 2, `evicted ${trimmed.byCap} bodies past cap to low watermark`);
      assert.ok(
        bodyBytes(w) <= lowWatermark,
        `${bodyBytes(w)} bytes left under low watermark ${lowWatermark}`,
      );
      // Adding a small body afterward stays below cap and triggers zero evictions on the next pass.
      w.store.commit({
        opId: 'hys-small',
        origin: 'sync',
        writes: [
          msg('hys-small', 'thys-small', 9, { flags: seen, date: now, internalDate: now }),
          { kind: 'body', accountId: ACCOUNT, remoteId: 'hys-small', body: PLAIN },
        ],
      });
      assert.ok(bodyBytes(w) <= cap);
      const next = await run(w);
      assert.equal(next.byAge, 0);
      assert.equal(next.byCap, 0);
    }));

  it('evicts opened messages strictly least-recently-read first', () =>
    withWorld(async w => {
      const seen = { seen: true, flagged: false, draft: false, fromMe: false };
      const body = variedBody(1000);
      w.store.commit({
        opId: 'lru-seed',
        origin: 'sync',
        writes: ['lru-1', 'lru-2', 'lru-3'].flatMap((id, i) => [
          msg(id, `tlru-${i}`, i, { flags: seen }),
          { kind: 'body' as const, accountId: ACCOUNT, remoteId: id, body },
        ]),
      });
      const each = w.store.read(
        q =>
          q.get<{ n: number }>(
            "SELECT length(b.data) AS n FROM bodies b JOIN messages m ON m.id = b.message_id WHERE m.remote_id = 'lru-1'",
          )!.n,
      );
      w.clock.advance(100 * DAY);
      await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:tlru-0` });
      w.clock.advance(10_000);
      await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:tlru-1` });
      w.clock.advance(10_000);
      await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:tlru-2` });
      w.clock.advance(10_000);
      // Fit two of the three opened bodies: T1 (lru-1) must go first.
      w.store.commit({
        opId: 'lru-cap-2',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: 2 * each } } }],
      });
      await run(w, { lowWatermarkRatio: 1 });
      assert.deepEqual(
        stored(w).filter(id => id.startsWith('lru-')),
        ['lru-2', 'lru-3'],
      );
      // Fit one body: T2 (lru-2) goes before T3 (lru-3).
      w.store.commit({
        opId: 'lru-cap-1',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: each } } }],
      });
      await run(w, { lowWatermarkRatio: 1 });
      assert.deepEqual(
        stored(w).filter(id => id.startsWith('lru-')),
        ['lru-3'],
      );
    }));

  it('re-opening the oldest opened message after RESTAMP_MS promotes it above newer opens', () =>
    withWorld(async w => {
      const seen = { seen: true, flagged: false, draft: false, fromMe: false };
      const body = variedBody(1000);
      w.store.commit({
        opId: 'promo-seed',
        origin: 'sync',
        writes: ['pro-1', 'pro-2', 'pro-3'].flatMap((id, i) => [
          msg(id, `tpro-${i}`, i, { flags: seen }),
          { kind: 'body' as const, accountId: ACCOUNT, remoteId: id, body },
        ]),
      });
      const each = w.store.read(
        q =>
          q.get<{ n: number }>(
            "SELECT length(b.data) AS n FROM bodies b JOIN messages m ON m.id = b.message_id WHERE m.remote_id = 'pro-1'",
          )!.n,
      );
      w.clock.advance(100 * DAY);
      await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:tpro-0` });
      w.clock.advance(10_000);
      await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:tpro-1` });
      w.clock.advance(10_000);
      await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:tpro-2` });
      // After RESTAMP_MS, re-opening pro-1 moves its stamp past pro-2 and pro-3.
      w.clock.advance(RESTAMP_MS + 1);
      await w.windowA.call('Thread/open', { threadId: `${ACCOUNT}:tpro-0` });
      w.clock.advance(10_000);
      w.store.commit({
        opId: 'promo-cap',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: 2 * each } } }],
      });
      await run(w, { lowWatermarkRatio: 1 });
      assert.deepEqual(
        stored(w).filter(id => id.startsWith('pro-')),
        ['pro-1', 'pro-3'],
        'pro-2 is now oldest and evicted before promoted pro-1',
      );
    }));

  it('keeps metadata, folders and FTS search on eviction, and re-fetch restores present state and stamps LRU', () =>
    withWorld(async w => {
      const seen = { seen: true, flagged: false, draft: false, fromMe: false };
      const uniqueBody = { text: 'The persimmon audit completed cleanly.', cidMap: {} };
      w.store.commit({
        opId: 'fts-evict',
        origin: 'sync',
        writes: [
          msg('fts-old', 't-fts', 1, {
            flags: seen,
            subject: 'Quarterly ledger',
            snippet: 'Summary attached',
            from: { address: 'finance@corp.example', name: 'Finance Team' },
          }),
          { kind: 'body', accountId: ACCOUNT, remoteId: 'fts-old', body: uniqueBody },
        ],
      });
      w.clock.advance(100 * DAY);
      await tick();
      assert.deepEqual(ftsHits(w, 'persimmon'), ['fts-old']);
      const docCountBefore = ftsRowCount(w);

      const evicted = await run(w);
      assert.equal(evicted.byAge, 1);
      assert.equal(stored(w).includes('fts-old'), false);
      assert.equal(await bodyState(w, 'fts-old'), 'evicted');

      // Metadata, folder placements and FTS search by body keyword all survive eviction.
      const meta = w.store.read(q =>
        q.get<{ subject: string; snippet: string; from_addr: string; parts: number }>(
          "SELECT subject, snippet, from_addr, parts FROM messages WHERE remote_id = 'fts-old'",
        ),
      );
      assert.equal(meta?.subject, 'Quarterly ledger');
      assert.equal(meta?.snippet, 'Summary attached');
      assert.equal(meta?.from_addr, 'finance@corp.example');
      assert.ok((meta!.parts & 8) !== 0 && (meta!.parts & 32) !== 0);
      const folders = w.store
        .read(q =>
          q.all<{ remote_id: string }>(
            `SELECT f.remote_id FROM message_folders mf
              JOIN folders f ON f.id = mf.folder_id
              JOIN messages m ON m.id = mf.message_id
              WHERE m.remote_id = 'fts-old'`,
          ),
        )
        .map(r => r.remote_id);
      assert.deepEqual(folders, ['INBOX']);
      assert.deepEqual(ftsHits(w, 'persimmon'), ['fts-old'], 'evicted body remains searchable');

      // On-demand re-fetch via MessageBody/get restores present state, keeps FTS clean, and stamps last_read_at.
      w.remote.clear();
      w.remote.set('fts-old', uniqueBody);
      const refetched = (await w.windowA.call('MessageBody/get', {
        messageId: `${ACCOUNT}:fts-old`,
      })) as { text: string };
      assert.equal(refetched.text, uniqueBody.text);
      assert.equal(await bodyState(w, 'fts-old'), 'present');
      assert.deepEqual(ftsHits(w, 'persimmon'), ['fts-old']);
      assert.equal(ftsRowCount(w), docCountBefore, 'no duplicate FTS rows after re-fetch');
      const stamped = w.store.read(q =>
        q.get<{ last_read_at: number | null; parts: number }>(
          "SELECT last_read_at, parts FROM messages WHERE remote_id = 'fts-old'",
        ),
      );
      assert.equal(stamped?.last_read_at, w.clock.now());
      assert.equal(stamped!.parts & 32, 0);

      // Because re-fetch stamped last_read_at, the next retention pass does not immediately re-evict it.
      w.clock.advance(60_000);
      const afterRefetch = await run(w);
      assert.equal(afterRefetch.byAge, 0);
      assert.equal(afterRefetch.byCap, 0);
      assert.ok(stored(w).includes('fts-old'));

      // Prefetching an absent body stores it without stamping last_read_at.
      w.remote.clear();
      w.remote.set('r3', PLAIN);
      await w.windowA.call('MessageBody/prefetch', { ids: [`${ACCOUNT}:r3`] });
      await tick();
      assert.ok(stored(w).includes('r3'), 'prefetch stored the body');
      const prefetchedStamp = w.store.read(
        q =>
          q.get<{ last_read_at: number | null }>(
            "SELECT last_read_at FROM messages WHERE remote_id = 'r3'",
          )!.last_read_at,
      );
      assert.equal(prefetchedStamp, null, 'prefetch never marks a message as read');
    }));

  it('falls back safely when retention settings contain zero, negative or invalid values', () =>
    withWorld(async w => {
      await seedOld(w);
      const defaults = defaultSettings().retention;
      const badDocs = [
        { retention: { bodyDays: 2, maxBodyBytes: 'huge' } },
        { retention: { bodyDays: 0, maxBodyBytes: -1024 } },
        { retention: { bodyDays: -5, maxBodyBytes: 0 } },
      ];
      for (const doc of badDocs) {
        w.rawSql('INSERT OR REPLACE INTO settings(id, data) VALUES(1, ?)', JSON.stringify(doc));
        const got = (await w.windowA.call('Settings/get', {})) as {
          retention: { bodyDays: number; maxBodyBytes: number };
        };
        assert.deepEqual(got.retention, defaults, `safe fallback for ${JSON.stringify(doc)}`);
      }
      // Non-finite numbers passed directly into withDefaults also fall back safely.
      assert.deepEqual(
        withDefaults({
          retention: { bodyDays: Number.NaN, maxBodyBytes: Number.POSITIVE_INFINITY },
        }).retention,
        defaults,
      );
      // With negative bodyDays and zero maxBodyBytes stored, retention uses defaults instead of wiping every body.
      const result = await run(w);
      assert.equal(result.byAge, 2, 'only the two old unmarked messages age out under default 90d');
      assert.equal(result.byCap, 0, 'zero/negative cap does not wipe the store');
      for (const kept of [
        'old-unread',
        'old-starred',
        'old-opened',
        'old-draft',
        'old-local',
        'new-read',
      ])
        assert.ok(stored(w).includes(kept), `${kept} stays under fallback defaults`);
    }));
});

/** The pass the way a desktop host runs it: the eng-host lane starts it after `FIRST_PASS_MS`, then every few hours. */
describe('body retention on a host', () => {
  const desktop = {
    appVersion: '9.9.9',
    device: { id: 'd', name: 'd' },
    resident: true,
    capabilities: { desktop: true },
  };
  const old = T0 - 100 * DAY;
  const seen = { seen: true, flagged: false, draft: false, fromMe: false };
  function seedHostMail(w: World) {
    w.store.commit({
      opId: 'host-old',
      origin: 'sync',
      writes: ['h-read', 'h-starred'].flatMap((id, i) => [
        msg(id, `th${i}`, 0, {
          flags: { ...seen, flagged: id === 'h-starred' },
          date: old,
          internalDate: old,
        }),
        { kind: 'body' as const, accountId: ACCOUNT, remoteId: id, body: PLAIN },
      ]),
    });
  }
  /** Fires due timers and lets the pass's yields run, until `done` or a bound. */
  async function pump(w: World, done: () => boolean) {
    for (let i = 0; i < 200 && !done(); i++) {
      w.clock.advance(0);
      await tick();
    }
  }

  it('a desktop engine drops old text on its own schedule and keeps starred mail', () =>
    withWorld(
      async w => {
        seedHostMail(w);
        w.clock.advance(FIRST_PASS_MS - 1);
        await pump(w, () => false);
        assert.ok(stored(w).includes('h-read'), 'nothing before the first pass is due');
        w.clock.advance(1);
        await pump(w, () => !stored(w).includes('h-read'));
        assert.deepEqual(
          stored(w).filter(id => id.startsWith('h-')),
          ['h-starred'],
        );
        assert.equal(await bodyState(w, 'h-read'), 'evicted');
        await pump(w, () => false); // the pass ends (its vacuum steps) and the loop sleeps until the next one
        // The next pass is scheduled: mail that ages out meanwhile goes then.
        w.store.commit({
          opId: 'host-unstar',
          origin: 'sync',
          writes: [msg('h-starred', 'th1', 0, { flags: seen, date: old, internalDate: old })],
        });
        w.clock.advance(PASS_EVERY_MS);
        await pump(w, () => !stored(w).includes('h-starred'));
        assert.ok(!stored(w).includes('h-starred'));
      },
      { host: desktop },
    ));

  it('a host without the desktop capability never runs it', () =>
    withWorld(async w => {
      seedHostMail(w);
      w.clock.advance(FIRST_PASS_MS + PASS_EVERY_MS);
      await pump(w, () => false);
      assert.ok(stored(w).includes('h-read'));
    }));
});
