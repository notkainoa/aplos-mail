import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CAP_LOW_WATERMARK_RATIO,
  retainBodies,
  type RetentionOptions,
} from '../../src/store/retention';
import { cacheKey } from '../../src/mail/render';
import { defaultSettings, withDefaults } from '../../src/runtime/settings';
import { ACCOUNT, frameOf, IDS, mailWorld, type World, type WorldOptions } from '../mail/harness';
import { msg } from './helpers';

async function withWorld(fn: (w: World) => Promise<void>, options?: WorldOptions) {
  const world = await mailWorld(options);
  try {
    await fn(world);
  } finally {
    await world.cleanup();
  }
}

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const run = (w: World, options: RetentionOptions = {}) =>
  retainBodies(w.engine.services, { pause: tick, ...options });

const stored = (w: World) =>
  w.store
    .read(q =>
      q.all<{ remote_id: string }>(
        'SELECT m.remote_id FROM bodies b JOIN messages m ON m.id = b.message_id ORDER BY m.remote_id',
      ),
    )
    .map(r => r.remote_id);

const bodyBytes = (w: World) =>
  w.store.read(
    q => q.get<{ n: number }>('SELECT COALESCE(SUM(length(data)), 0) AS n FROM bodies')!.n,
  );

function variedBody(size: number) {
  let state = 0x12345678;
  let text = '';
  for (let i = 0; i < size; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    text += String.fromCharCode(33 + (state % 90));
  }
  return { text, cidMap: {} };
}

describe('body retention hardening edge cases', () => {
  it('prefetch warms Mail/frame cache without stamping, and interactive Mail/frame hit stamps last_read_at', () =>
    withWorld(async w => {
      const readStamp = () =>
        w.store.read(
          q =>
            q.get<{ last_read_at: number | null }>(
              "SELECT last_read_at FROM messages WHERE remote_id = 'r3'",
            )!.last_read_at,
        );
      assert.deepEqual(await w.windowA.call('MessageBody/prefetch', { ids: [IDS.remote] }), {
        ok: true,
      });
      await tick();
      const request = { messageId: IDS.remote, policy: 'block' as const, quotesOpen: false };
      const key = cacheKey(request, w.refOf(IDS.remote), 'v1');
      assert.ok(w.engine.services.mailFrames.cache.has(key), 'prefetch warmed the frame cache');
      assert.equal(readStamp(), null, 'prefetch leaves last_read_at unset');

      const rendersBefore = w.renders.length;
      await frameOf(w.windowA, { messageId: IDS.remote, imagePolicy: 'block' });
      assert.equal(w.renders.length, rendersBefore, 'Mail/frame served from warmed cache');
      assert.equal(readStamp(), w.clock.now(), 'interactive cache hit stamps last_read_at');
    }));

  it('repeated MessageBody/get and Mail/frame within RESTAMP_MS write zero extra commits or seq bumps', () =>
    withWorld(async w => {
      const commits = () =>
        w.store.read(q => q.get<{ n: number }>('SELECT count(*) AS n FROM commits')!.n);
      await w.windowA.call('MessageBody/get', { messageId: IDS.remote });
      await frameOf(w.windowA, { messageId: IDS.remote, imagePolicy: 'block' });
      const before = { commits: commits(), seq: w.store.seq() };

      w.clock.advance(60_000);
      await w.windowA.call('MessageBody/get', { messageId: IDS.remote });
      await frameOf(w.windowA, { messageId: IDS.remote, imagePolicy: 'block' });
      assert.deepEqual(
        { commits: commits(), seq: w.store.seq() },
        before,
        'no extra commit or seq bump within RESTAMP_MS',
      );
    }));

  it('handles lowWatermarkRatio bounds, exempt-heavy stores, and non-integer/above-max retention settings', () =>
    withWorld(async w => {
      const defaults = defaultSettings().retention;
      for (const bad of [
        { retention: { bodyDays: 90.5, maxBodyBytes: 1024 } },
        { retention: { bodyDays: 36_501, maxBodyBytes: 1024 } },
        { retention: { bodyDays: 90, maxBodyBytes: 1024.5 } },
      ]) {
        const coerced = withDefaults(bad).retention;
        if (bad.retention.bodyDays !== 90) assert.equal(coerced.bodyDays, defaults.bodyDays);
        if (bad.retention.maxBodyBytes !== 1024)
          assert.equal(coerced.maxBodyBytes, defaults.maxBodyBytes);
      }

      // Invalid lowWatermarkRatio (<= 0, NaN, Infinity) falls back to CAP_LOW_WATERMARK_RATIO; > 1 clamps to 1.
      const seen = { seen: true, flagged: false, draft: false, fromMe: false };
      const body = variedBody(1000);
      const now = w.clock.now();
      for (const ratio of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        w.store.commit({
          opId: `ratio-seed-${String(ratio)}`,
          origin: 'sync',
          writes: Array.from({ length: 10 }, (_, i) => [
            msg(`rat-${String(ratio)}-${i}`, `trat-${String(ratio)}-${i}`, i, {
              flags: seen,
              date: now - (10 - i) * 1000,
              internalDate: now - (10 - i) * 1000,
            }),
            {
              kind: 'body' as const,
              accountId: ACCOUNT,
              remoteId: `rat-${String(ratio)}-${i}`,
              body,
            },
          ]).flat(),
        });
        const total = bodyBytes(w);
        const cap = Math.floor(total * 0.95);
        w.store.commit({
          opId: `ratio-cap-${String(ratio)}`,
          origin: 'local',
          writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: cap } } }],
        });
        const res = await run(w, { lowWatermarkRatio: ratio });
        assert.ok(res.byCap > 0);
        assert.ok(
          bodyBytes(w) <= Math.floor(cap * CAP_LOW_WATERMARK_RATIO),
          `ratio ${String(ratio)} fell back to CAP_LOW_WATERMARK_RATIO`,
        );
        assert.ok(stored(w).length > 0, `ratio ${String(ratio)} did not collapse target to 0`);
      }

      // Ratio > 1 clamps to 1 (evicts only down to cap, not further).
      const beforeClamp = bodyBytes(w);
      const each = w.store.read(
        q =>
          q.get<{ n: number }>('SELECT length(data) AS n FROM bodies ORDER BY message_id LIMIT 1')!
            .n,
      );
      const clampCap = Math.max(1, beforeClamp - Math.floor(each / 2));
      w.store.commit({
        opId: 'ratio-clamp-cap',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: clampCap } } }],
      });
      const clamped = await run(w, { lowWatermarkRatio: 2.5 });
      assert.equal(clamped.byCap, 1, 'ratio > 1 clamps to 1 and evicts only what exceeds cap');

      // Exempt bodies (draft + local-only) exceeding maxBodyBytes: bounded exit, zero exempt eviction.
      w.store.commit({
        opId: 'exempt-only',
        origin: 'local',
        writes: [
          msg('ex-local', 'tex-local', 1, { flags: seen, date: now, internalDate: now }),
          { kind: 'body', accountId: ACCOUNT, remoteId: 'ex-local', body },
        ],
      });
      w.store.commit({
        opId: 'exempt-draft',
        origin: 'sync',
        writes: [
          msg('ex-draft', 'tex-draft', 2, {
            flags: { ...seen, draft: true },
            date: now,
            internalDate: now,
          }),
          { kind: 'body', accountId: ACCOUNT, remoteId: 'ex-draft', body },
        ],
      });
      // Tiny cap (1 byte) also exercises the target >= 1 floor when maxBodyBytes >= 1.
      w.store.commit({
        opId: 'tiny-cap',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: 1 } } }],
      });
      await run(w);
      const remaining = stored(w);
      assert.ok(remaining.includes('ex-local'), 'local-only body survives tiny cap');
      assert.ok(remaining.includes('ex-draft'), 'draft body survives tiny cap');
      // Running again exits cleanly with zero evictions when only exempt bodies remain over cap.
      const bounded = await run(w);
      assert.equal(bounded.byAge, 0);
      assert.equal(bounded.byCap, 0);
    }));

  it('when exempt bodies exceed the low watermark, evicts only back to maxBodyBytes and keeps remaining candidates', () =>
    withWorld(async w => {
      const seen = { seen: true, flagged: false, draft: false, fromMe: false };
      const exemptBody = variedBody(12_000);
      const candBody = variedBody(800);
      const now = w.clock.now();
      const baseBytes = bodyBytes(w);
      w.store.commit({
        opId: 'kept-above-target-local',
        origin: 'local',
        writes: [
          msg('kl-big', 'tkl-big', 0, { flags: seen, date: now, internalDate: now }),
          { kind: 'body', accountId: ACCOUNT, remoteId: 'kl-big', body: exemptBody },
        ],
      });
      w.store.commit({
        opId: 'kept-above-target-evict',
        origin: 'sync',
        writes: [
          msg('ke-old', 'tke-0', 0, {
            flags: seen,
            date: now - 20_000,
            internalDate: now - 20_000,
          }),
          { kind: 'body', accountId: ACCOUNT, remoteId: 'ke-old', body: candBody },
          msg('ke-keep', 'tke-1', 1, {
            flags: { ...seen, flagged: true },
            date: now + 10_000,
            internalDate: now + 10_000,
          }),
          { kind: 'body', accountId: ACCOUNT, remoteId: 'ke-keep', body: candBody },
        ],
      });
      const sizeOf = (remoteId: string) =>
        w.store.read(
          q =>
            q.get<{ n: number }>(
              'SELECT length(data) AS n FROM bodies b JOIN messages m ON m.id = b.message_id WHERE m.remote_id = ?',
              remoteId,
            )!.n,
        );
      const keptSize = sizeOf('kl-big');
      const candSize = sizeOf('ke-old');
      const cap = baseBytes + keptSize + candSize;
      assert.ok(
        keptSize > Math.floor(cap * CAP_LOW_WATERMARK_RATIO),
        'fixture guarantees exempt bytes exceed the low watermark',
      );
      w.store.commit({
        opId: 'kept-above-target-cap',
        origin: 'local',
        writes: [{ kind: 'settings', patch: { retention: { maxBodyBytes: cap } } }],
      });
      const res = await run(w);
      assert.ok(res.byCap >= 1);
      assert.ok(bodyBytes(w) <= cap, 'evicts down to fit within maxBodyBytes');
      assert.ok(
        bodyBytes(w) > Math.floor(cap * CAP_LOW_WATERMARK_RATIO),
        'stops at maxBodyBytes rather than wiping candidates below the unreachable low watermark',
      );
      assert.ok(
        stored(w).includes('ke-keep'),
        'starred candidate is not wiped when exempt > target',
      );
      assert.equal(stored(w).includes('ke-old'), false);
    }));
});
