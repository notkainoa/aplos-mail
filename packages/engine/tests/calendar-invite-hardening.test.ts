import assert from 'node:assert/strict';
import test from 'node:test';
import { ContractError } from '@aplos/contract/contract-error';
import { MAX_ICS_BYTES } from '../src/calendar/ics';
import { MAX_ICS_PER_PAGE, MAX_ICS_PER_THREAD } from '../src/calendar/invite';
import { cid, createInviteWorld, icsFixture } from './calendar-invite.helpers';
import { accountWrite } from './store/helpers';

// Hardening & review regression tests for S1 Invite / Mail-to-Event Link:
// single-occurrence RECURRENCE-ID binding, METHOD:PUBLISH filtering, removing accounts,
// and SQL size + per-thread / per-page local ICS disk-read caps.

test('single-occurrence RECURRENCE-ID matches only the exception row, never falls back to master, and RSVPs only that occurrence', async () => {
  const w = await createInviteWorld();
  try {
    const masterStart = w.clock.now() + 86_400_000;
    const occStart = masterStart + 7 * 86_400_000;
    w.seedEvent({
      remoteId: 'ev-series',
      uid: 'weekly-standup@cal.example',
      title: 'Weekly standup (series)',
      myResponse: 'accepted',
      startUtc: masterStart,
      endUtc: masterStart + 30 * 60_000,
    });
    w.seedEvent({
      remoteId: 'ev-series_20261110T170000Z',
      masterRemoteId: 'ev-series',
      recurrenceId: '20261110T170000Z',
      uid: 'weekly-standup@cal.example',
      title: 'Weekly standup (moved Tuesday)',
      myResponse: 'needsAction',
      startUtc: occStart,
      endUtc: occStart + 30 * 60_000,
    });

    // TZID-zoned RECURRENCE-ID resolves to 20261110T170000Z and binds to the exception row.
    w.seedMailWithIcs({
      threadId: 't-occ-tzid',
      messageId: 'm-occ-tzid',
      cachedContent: icsFixture({
        uid: 'weekly-standup@cal.example',
        method: 'REQUEST',
        recurrenceIdLine: 'RECURRENCE-ID;TZID=America/New_York:20261110T120000',
      }),
    });
    // UTC Z RECURRENCE-ID for the same exception row.
    w.seedMailWithIcs({
      threadId: 't-occ-utc',
      messageId: 'm-occ-utc',
      cachedContent: icsFixture({
        uid: 'weekly-standup@cal.example',
        method: 'REQUEST',
        recurrenceIdLine: 'RECURRENCE-ID:20261110T170000Z',
      }),
    });
    // Absent exception row: MUST NOT fall back to the master row (for REQUEST or CANCEL).
    w.seedMailWithIcs({
      threadId: 't-occ-absent',
      messageId: 'm-occ-absent',
      cachedContent: icsFixture({
        uid: 'weekly-standup@cal.example',
        method: 'REQUEST',
        recurrenceIdLine: 'RECURRENCE-ID:20261117T170000Z',
      }),
    });
    w.seedMailWithIcs({
      threadId: 't-occ-cancel-absent',
      messageId: 'm-occ-cancel-absent',
      cachedContent: icsFixture({
        uid: 'weekly-standup@cal.example',
        method: 'CANCEL',
        recurrenceIdLine: 'RECURRENCE-ID;TZID=America/New_York:20261124T120000',
      }),
    });

    const tzGot = await w.call('Record/get', { conversationId: cid('t-occ-tzid') });
    assert.equal(tzGot.record.invite?.title, 'Weekly standup (moved Tuesday)');
    assert.equal(tzGot.record.invite?.answer, undefined);
    assert.equal(tzGot.record.invite?.canAnswer, true);

    const utcGot = await w.call('Record/get', { conversationId: cid('t-occ-utc') });
    assert.equal(utcGot.record.invite?.title, 'Weekly standup (moved Tuesday)');

    const absentGot = await w.call('Record/get', { conversationId: cid('t-occ-absent') });
    assert.equal(absentGot.record.invite, undefined);

    const cancelAbsentGot = await w.call('Record/get', {
      conversationId: cid('t-occ-cancel-absent'),
    });
    assert.equal(cancelAbsentGot.record.invite, undefined);

    // Record/rsvp on absent exception rejects with notFound instead of RSVPing the master series.
    await assert.rejects(
      w.call('Record/rsvp', {
        opId: 'rsvp-occ-absent',
        conversationId: cid('t-occ-absent'),
        answer: 'no',
        notify: false,
      }),
      (e: unknown) => e instanceof ContractError && e.type === 'notFound',
    );
    assert.deepEqual(w.rsvpCalls, []);

    // Record/rsvp on matched exception sends scope: 'occurrence' with its recurrenceId.
    await w.call('Record/rsvp', {
      opId: 'rsvp-occ-1',
      conversationId: cid('t-occ-tzid'),
      answer: 'no',
      notify: false,
    });
    assert.deepEqual(w.rsvpCalls, [
      {
        remoteId: 'ev-series',
        recurrenceId: '20261110T170000Z',
        response: 'declined',
        notify: false,
        scope: 'occurrence',
      },
    ]);
    // Exception updated to 'no', master row stays untouched ('accepted').
    const afterOcc = await w.call('Record/get', { conversationId: cid('t-occ-tzid') });
    assert.equal(afterOcc.record.invite?.answer, 'no');
    const masterRow = w.store.read(q =>
      q.get<{ data: string }>(
        "SELECT data FROM events WHERE remote_id = 'ev-series' AND recurrence_id = ''",
      ),
    );
    const masterJson = JSON.parse(masterRow!.data) as {
      attendees: { self?: boolean; responseStatus: string }[];
    };
    assert.equal(masterJson.attendees.find(a => a.self)?.responseStatus, 'accepted');
  } finally {
    await w.cleanup();
  }
});

test('METHOD:PUBLISH is ignored and does not shadow an earlier REQUEST', async () => {
  const w = await createInviteWorld();
  try {
    w.seedEvent({ remoteId: 'ev-pub', uid: 'pub-test@cal.example' });
    w.seedMailWithIcs({
      threadId: 't-pub-only',
      messageId: 'm-pub-only',
      cachedContent: icsFixture({ uid: 'pub-test@cal.example', method: 'PUBLISH' }),
    });
    w.seedMailWithIcs({
      threadId: 't-req-then-pub',
      messageId: 'm-req-1',
      minutes: 1,
      cachedContent: icsFixture({ uid: 'pub-test@cal.example', method: 'REQUEST' }),
    });
    w.seedMailWithIcs({
      threadId: 't-req-then-pub',
      messageId: 'm-pub-2',
      minutes: 5,
      cachedContent: icsFixture({ uid: 'pub-test@cal.example', method: 'PUBLISH' }),
    });

    assert.equal(
      (await w.call('Record/get', { conversationId: cid('t-pub-only') })).record.invite,
      undefined,
    );
    assert.equal(
      (await w.call('Record/get', { conversationId: cid('t-req-then-pub') })).record.invite?.title,
      'Design review',
    );
  } finally {
    await w.cleanup();
  }
});

test('accounts being removed are excluded from invite linking and Record/rsvp', async () => {
  const w = await createInviteWorld();
  try {
    w.seedEvent({ remoteId: 'ev-rem', uid: 'removing@cal.example' });
    w.seedMailWithIcs({
      threadId: 't-rem',
      messageId: 'm-rem',
      cachedContent: icsFixture({ uid: 'removing@cal.example', method: 'REQUEST' }),
    });
    assert.equal(
      (await w.call('Record/get', { conversationId: cid('t-rem') })).record.invite?.title,
      'Design review',
    );

    w.store.commit({
      opId: 'mark-removing',
      origin: 'local',
      writes: [{ ...accountWrite, status: { state: 'removing' } as never }],
    });
    w.parts.reads.length = 0;

    assert.equal(
      (await w.call('Record/get', { conversationId: cid('t-rem') })).record.invite,
      undefined,
    );
    const home = await w.call('Record/home', {});
    const homeRow = home.records.find(r => r.conversationId === cid('t-rem'));
    assert.equal(homeRow?.invite, undefined);
    assert.deepEqual(w.parts.reads, [], 'does not read ICS bytes for a removing account');

    await assert.rejects(
      w.call('Record/rsvp', {
        opId: 'rsvp-rem',
        conversationId: cid('t-rem'),
        answer: 'yes',
        notify: false,
      }),
      (e: unknown) => e instanceof ContractError && e.type === 'notFound',
    );
    assert.deepEqual(w.rsvpCalls, []);
  } finally {
    await w.cleanup();
  }
});

test('oversized .ics attachments are skipped in SQL and disk reads are capped per thread and per Home page', async () => {
  const w = await createInviteWorld();
  try {
    w.seedEvent({ remoteId: 'ev-cap', uid: 'cap@cal.example' });

    // 1. Oversized attachment (declared size > MAX_ICS_BYTES) is never loaded from disk.
    w.seedMailWithIcs({
      threadId: 't-oversized',
      messageId: 'm-oversized',
      size: MAX_ICS_BYTES + 1,
      cachedContent: icsFixture({ uid: 'cap@cal.example', method: 'REQUEST' }),
    });
    w.parts.reads.length = 0;
    const over = await w.call('Record/get', { conversationId: cid('t-oversized') });
    assert.equal(over.record.invite, undefined);
    assert.deepEqual(w.parts.reads, [], 'oversized .ics is filtered in SQL before any disk read');

    // 2. Per-thread cap: an older valid REQUEST behind MAX_ICS_PER_THREAD + 3 REPLY parts stops at MAX_ICS_PER_THREAD reads.
    w.seedMailWithIcs({
      threadId: 't-many',
      messageId: 'm-many-req',
      minutes: 1,
      cachedContent: icsFixture({ uid: 'cap@cal.example', method: 'REQUEST' }),
    });
    for (let i = 0; i < MAX_ICS_PER_THREAD + 3; i++) {
      w.seedMailWithIcs({
        threadId: 't-many',
        messageId: `m-many-reply-${i}`,
        minutes: 10 + i,
        cachedContent: icsFixture({ uid: 'cap@cal.example', method: 'REPLY' }),
      });
    }
    w.parts.reads.length = 0;
    const many = await w.call('Record/get', { conversationId: cid('t-many') });
    assert.equal(many.record.invite, undefined);
    assert.equal(w.parts.reads.length, MAX_ICS_PER_THREAD);

    // 3. Per-page cap: Record/home caps total ICS disk reads at MAX_ICS_PER_PAGE across the page.
    const totalThreads = MAX_ICS_PER_PAGE + 10;
    for (let i = 0; i < totalThreads; i++) {
      w.seedMailWithIcs({
        threadId: `t-page-${i}`,
        messageId: `m-page-${i}`,
        minutes: 100 + i,
        cachedContent: icsFixture({ uid: 'cap@cal.example', method: 'REQUEST' }),
      });
    }
    w.parts.reads.length = 0;
    const home = await w.call('Record/home', { limit: 200 });
    assert.equal(w.parts.reads.length, MAX_ICS_PER_PAGE);
    const linkedCount = home.records.filter(r => r.invite !== undefined).length;
    assert.equal(linkedCount, MAX_ICS_PER_PAGE);
  } finally {
    await w.cleanup();
  }
});
