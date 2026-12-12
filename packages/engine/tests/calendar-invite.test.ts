import assert from 'node:assert/strict';
import test from 'node:test';
import { getMethod } from '@aplos/contract';
import { ContractError } from '@aplos/contract/contract-error';
import { eventFactWrites } from '../src/sync/calendar-facts';
import {
  cid,
  createInviteWorld,
  icsFixture,
  makeEventFacts,
  settle,
} from './calendar-invite.helpers';
import { T0, accountWrite } from './store/helpers';

// S1 Invite / Mail-to-Event Link: local-only ICS UID+METHOD parsing, calendar UID sync persistence,
// `record.invite` on Record/get & Record/home, and `Record/rsvp` through existing `calendarHolds`.

// --------------------------------------------------------------------------- Lazy local-only invariant

test('lazy local-only invariant: uncached remote ICS attachments are never fetched or parsed', async () => {
  const w = await createInviteWorld();
  try {
    w.seedEvent({ remoteId: 'ev-1', uid: 'remote-only@cal.example' });
    w.seedMailWithIcs({
      threadId: 't-absent',
      messageId: 'm-absent',
      state: 'absent',
    });
    w.seedMailWithIcs({
      threadId: 't-fetching',
      messageId: 'm-fetching',
      state: 'fetching',
    });

    const a = await w.call('Record/get', { conversationId: cid('t-absent') });
    const f = await w.call('Record/get', { conversationId: cid('t-fetching') });
    const home = await w.call('Record/home', {});

    assert.equal(a.record.invite, undefined);
    assert.equal(f.record.invite, undefined);
    assert.ok(home.records.every(r => r.invite === undefined));
    assert.deepEqual(w.parts.reads, [], 'never touches attachmentFiles for non-present rows');
    assert.deepEqual(w.networkAttachmentCalls, [], 'never triggers a provider attachment fetch');
  } finally {
    await w.cleanup();
  }
});

test('evicted local ICS file yields absent invite quietly without network fetch', async () => {
  const w = await createInviteWorld();
  try {
    w.seedEvent({ remoteId: 'ev-evicted', uid: 'evicted@cal.example' });
    w.seedMailWithIcs({
      threadId: 't-evicted',
      messageId: 'm-evicted',
      cachedContent: icsFixture({ uid: 'evicted@cal.example', method: 'REQUEST' }),
    });
    w.parts.files.clear();

    const got = await w.call('Record/get', { conversationId: cid('t-evicted') });
    assert.equal(got.record.invite, undefined);
    assert.deepEqual(w.networkAttachmentCalls, []);
  } finally {
    await w.cleanup();
  }
});

// --------------------------------------------------------------------------- record.invite linking

test('Record/get and Record/home populate record.invite from local ICS UID matched to stored calendar event', async () => {
  const w = await createInviteWorld();
  try {
    const startUtc = T0 + 3 * 86_400_000;
    const endUtc = startUtc + 45 * 60_000;
    w.seedEvent({
      remoteId: 'ev-design',
      uid: 'design-review-1@cal.example',
      title: 'Design review',
      location: 'Room 4',
      conference: { url: 'https://meet.example/design-4', label: 'Meet' },
      myResponse: 'tentative',
      startUtc,
      endUtc,
    });
    w.seedMailWithIcs({
      threadId: 't-invite',
      messageId: 'm-invite',
      cachedContent: icsFixture({
        uid: 'design-review-1@cal.example',
        method: 'REQUEST',
        fold: true,
        withAlarm: true,
      }),
    });

    const got = await w.call('Record/get', { conversationId: cid('t-invite') });
    assert.ok(getMethod('Record/get').output.safeParse(got).success);
    assert.deepEqual(got.record.invite, {
      title: 'Design review',
      start: { type: 'utc', utc: startUtc },
      end: { type: 'utc', utc: endUtc },
      allDay: false,
      location: 'Room 4',
      conference: { url: 'https://meet.example/design-4', label: 'Meet' },
      organizer: {
        address: 'noor@team.example',
        name: 'Noor',
        response: 'accepted',
        organizer: true,
        self: false,
      },
      attendees: [
        {
          address: 'noor@team.example',
          name: 'Noor',
          response: 'accepted',
          organizer: true,
          self: false,
        },
        {
          address: 'owner@mail.example',
          name: 'Owner',
          response: 'tentative',
          organizer: false,
          self: true,
        },
      ],
      answer: 'maybe',
      canAnswer: true,
    });

    const home = await w.call('Record/home', {});
    assert.ok(getMethod('Record/home').output.safeParse(home).success);
    const inHome = home.records.find(r => r.conversationId === cid('t-invite'));
    assert.deepEqual(inHome?.invite, got.record.invite);
    assert.deepEqual(w.networkAttachmentCalls, []);
  } finally {
    await w.cleanup();
  }
});

test('record.invite is absent when UID has no matching event or only METHOD:REPLY exists; newer REPLY does not shadow REQUEST', async () => {
  const w = await createInviteWorld();
  try {
    w.seedEvent({ remoteId: 'ev-match', uid: 'matched@cal.example' });
    w.seedMailWithIcs({
      threadId: 't-missing',
      messageId: 'm-missing',
      cachedContent: icsFixture({ uid: 'no-such-event@cal.example', method: 'REQUEST' }),
    });
    w.seedMailWithIcs({
      threadId: 't-reply-only',
      messageId: 'm-reply-only',
      cachedContent: icsFixture({ uid: 'matched@cal.example', method: 'REPLY' }),
    });
    w.seedMailWithIcs({
      threadId: 't-req-then-reply',
      messageId: 'm-req',
      minutes: 1,
      cachedContent: icsFixture({ uid: 'matched@cal.example', method: 'REQUEST' }),
    });
    w.seedMailWithIcs({
      threadId: 't-req-then-reply',
      messageId: 'm-reply',
      minutes: 5,
      cachedContent: icsFixture({ uid: 'matched@cal.example', method: 'REPLY' }),
    });

    assert.equal(
      (await w.call('Record/get', { conversationId: cid('t-missing') })).record.invite,
      undefined,
    );
    assert.equal(
      (await w.call('Record/get', { conversationId: cid('t-reply-only') })).record.invite,
      undefined,
    );
    const shadowed = (await w.call('Record/get', { conversationId: cid('t-req-then-reply') }))
      .record.invite;
    assert.equal(shadowed?.title, 'Design review');
    assert.equal(shadowed?.canAnswer, true);
    assert.equal(shadowed?.answer, undefined, 'needsAction maps to absent answer');
  } finally {
    await w.cleanup();
  }
});

test('cancelled, self-organized, and read-only invites report canAnswer: false and refuse Record/rsvp', async () => {
  const w = await createInviteWorld();
  try {
    w.seedEvent({
      remoteId: 'ev-cancel-status',
      uid: 'cancelled@cal.example',
      status: 'cancelled',
    });
    w.seedEvent({ remoteId: 'ev-cancel-ics', uid: 'cancel-ics@cal.example', status: 'confirmed' });
    w.seedEvent({ remoteId: 'ev-mine', uid: 'mine@cal.example', organizerIsSelf: true });
    w.seedEvent({
      calendarRemoteId: 'readonly-cal',
      remoteId: 'ev-ro',
      uid: 'readonly@cal.example',
    });

    w.seedMailWithIcs({
      threadId: 't-cancel-status',
      messageId: 'm-cs',
      cachedContent: icsFixture({ uid: 'cancelled@cal.example', method: 'REQUEST' }),
    });
    w.seedMailWithIcs({
      threadId: 't-cancel-ics',
      messageId: 'm-ci',
      cachedContent: icsFixture({ uid: 'cancel-ics@cal.example', method: 'CANCEL' }),
    });
    w.seedMailWithIcs({
      threadId: 't-mine',
      messageId: 'm-mine',
      cachedContent: icsFixture({ uid: 'mine@cal.example', method: 'REQUEST' }),
    });
    w.seedMailWithIcs({
      threadId: 't-ro',
      messageId: 'm-ro',
      cachedContent: icsFixture({ uid: 'readonly@cal.example', method: 'REQUEST' }),
    });

    for (const thread of ['t-cancel-status', 't-cancel-ics', 't-mine', 't-ro']) {
      const { record } = await w.call('Record/get', { conversationId: cid(thread) });
      assert.equal(record.invite?.canAnswer, false, `${thread} cannot be answered`);
    }

    await assert.rejects(
      w.call('Record/rsvp', {
        opId: 'r-cs',
        conversationId: cid('t-cancel-status'),
        answer: 'yes',
      }),
      (e: unknown) => e instanceof ContractError && e.type === 'conflict',
    );
    await assert.rejects(
      w.call('Record/rsvp', { opId: 'r-ci', conversationId: cid('t-cancel-ics'), answer: 'yes' }),
      (e: unknown) => e instanceof ContractError && e.type === 'conflict',
    );
    await assert.rejects(
      w.call('Record/rsvp', { opId: 'r-mine', conversationId: cid('t-mine'), answer: 'yes' }),
      (e: unknown) => e instanceof ContractError && e.type === 'unsupported',
    );
    await assert.rejects(
      w.call('Record/rsvp', { opId: 'r-ro', conversationId: cid('t-ro'), answer: 'yes' }),
      (e: unknown) =>
        e instanceof ContractError &&
        e.type === 'unsupported' &&
        e.body.reasonCode === 'calendar.readOnly',
    );
    assert.deepEqual(w.rsvpCalls, [], 'no refused RSVP ever reaches the provider');
  } finally {
    await w.cleanup();
  }
});

// --------------------------------------------------------------------------- Record/rsvp via calendarHolds

test('Record/rsvp flows through calendarHolds: held during undo window, cancellable by Operation/undo, then delivered and reflected in record.invite', async () => {
  const w = await createInviteWorld();
  try {
    w.seedEvent({
      remoteId: 'ev-rsvp',
      uid: 'rsvp-flow@cal.example',
      myResponse: 'needsAction',
      startUtc: w.clock.now() + 86_400_000,
      endUtc: w.clock.now() + 86_400_000 + 3_600_000,
    });
    w.seedMailWithIcs({
      threadId: 't-rsvp',
      messageId: 'm-rsvp',
      cachedContent: icsFixture({ uid: 'rsvp-flow@cal.example', method: 'REQUEST' }),
    });

    // 1. First RSVP is held and then undone before the provider hears of it.
    const held1 = await w.call('Record/rsvp', {
      opId: 'rsvp-undo-1',
      conversationId: cid('t-rsvp'),
      answer: 'no',
    });
    assert.ok(getMethod('Record/rsvp').output.safeParse(held1).success);
    assert.equal(held1.undoable, true);
    assert.equal(held1.undoUntil, w.clock.now() + 8_000);
    assert.deepEqual(w.rsvpCalls, [], 'nothing sent while inside undo window');

    const queuedOp = (await w.call('Operation/get', { opIds: ['rsvp-undo-1'] })).list[0]!;
    assert.equal(queuedOp.state, 'queued');
    assert.equal(queuedOp.kind, 'Record/rsvp');
    assert.equal(queuedOp.scope, 'send');
    assert.equal(queuedOp.undoable, true);

    // Concurrent RSVP to the same linked event is blocked while the first hold is pending.
    await assert.rejects(
      w.call('Record/rsvp', {
        opId: 'rsvp-clash',
        conversationId: cid('t-rsvp'),
        answer: 'yes',
      }),
      (e: unknown) =>
        e instanceof ContractError &&
        e.type === 'conflict' &&
        e.body.reasonCode === 'calendar.holdPending',
    );

    // Listener without `send` scope cannot undo a held Record/rsvp.
    const cheap = w.engine.connect({
      kind: 'listener',
      via: 'socket',
      clientId: 'tool-1',
      scopes: ['read', 'triage'],
    });
    await assert.rejects(
      cheap.call('Operation/undo', { opId: 'rsvp-undo-1', undoOpId: 'u-denied' }),
      (e: unknown) => e instanceof ContractError && e.type === 'forbidden',
    );

    // Undo cancels the hold; advancing the clock never calls the fake calendar provider.
    await w.call('Operation/undo', { opId: 'rsvp-undo-1', undoOpId: 'u-ok' });
    assert.equal(
      (await w.call('Operation/get', { opIds: ['rsvp-undo-1'] })).list[0]!.state,
      'cancelled',
    );
    w.clock.advance(15_000);
    await settle();
    assert.deepEqual(w.rsvpCalls, [], 'cancelled RSVP never reaches provider');

    // 2. Second RSVP completes after the hold window and updates stored event + record.invite.
    const held2 = await w.call('Record/rsvp', {
      opId: 'rsvp-send-1',
      conversationId: cid('t-rsvp'),
      answer: 'yes',
    });
    assert.equal(held2.undoable, true);
    w.clock.advance(9_000);
    await settle();

    assert.deepEqual(w.rsvpCalls, [
      { remoteId: 'ev-rsvp', response: 'accepted', notify: true, scope: 'series' },
    ]);
    assert.equal(
      (await w.call('Operation/get', { opIds: ['rsvp-send-1'] })).list[0]!.state,
      'synced',
    );

    const after = await w.call('Record/get', { conversationId: cid('t-rsvp') });
    assert.equal(after.record.invite?.answer, 'yes');
    assert.equal(after.record.invite?.canAnswer, true);

    // 3. notify: false bypasses the undo hold and delivers immediately.
    const immediate = await w.call('Record/rsvp', {
      opId: 'rsvp-direct',
      conversationId: cid('t-rsvp'),
      answer: 'maybe',
      notify: false,
    });
    assert.equal(immediate.undoable, false);
    assert.equal(w.rsvpCalls.length, 2);
    assert.deepEqual(w.rsvpCalls[1], {
      remoteId: 'ev-rsvp',
      response: 'tentative',
      notify: false,
      scope: 'series',
    });
    assert.equal(
      (await w.call('Record/get', { conversationId: cid('t-rsvp') })).record.invite?.answer,
      'maybe',
    );
  } finally {
    await w.cleanup();
  }
});

test('events on another account with the same UID never link across accounts', async () => {
  const w = await createInviteWorld();
  try {
    w.store.commit({
      opId: 'other-acct',
      origin: 'sync',
      writes: [
        { ...accountWrite, id: 'acct-2', address: 'other@mail.example' },
        {
          kind: 'calendar',
          accountId: 'acct-2',
          remoteId: 'primary',
          name: 'Other',
          primary: true,
          hidden: false,
          readOnly: false,
          selected: true,
        },
        ...eventFactWrites('acct-2', 'primary', {
          upserts: [makeEventFacts({ remoteId: 'ev-other', uid: 'cross-acct@cal.example' })],
          removals: [],
        }),
      ],
    });
    w.seedMailWithIcs({
      threadId: 't-cross',
      messageId: 'm-cross',
      cachedContent: icsFixture({ uid: 'cross-acct@cal.example', method: 'REQUEST' }),
    });
    const got = await w.call('Record/get', { conversationId: cid('t-cross') });
    assert.equal(got.record.invite, undefined);
  } finally {
    await w.cleanup();
  }
});

test('Record/rsvp refuses missing conversation or unlinked conversation with notFound and requires send scope', async () => {
  const w = await createInviteWorld();
  try {
    w.seedMailWithIcs({
      threadId: 't-unlinked',
      messageId: 'm-unlinked',
      cachedContent: icsFixture({ uid: 'missing@cal.example', method: 'REQUEST' }),
    });

    await assert.rejects(
      w.call('Record/rsvp', { opId: 'nf-1', conversationId: cid('nope'), answer: 'yes' }),
      (e: unknown) => e instanceof ContractError && e.type === 'notFound',
    );
    await assert.rejects(
      w.call('Record/rsvp', { opId: 'nf-2', conversationId: cid('t-unlinked'), answer: 'yes' }),
      (e: unknown) => e instanceof ContractError && e.type === 'notFound',
    );

    const noSend = w.engine.connect({
      kind: 'listener',
      via: 'socket',
      clientId: 'tool-2',
      scopes: ['read', 'triage'],
    });
    await assert.rejects(
      noSend.call('Record/rsvp', {
        opId: 'deny-1',
        conversationId: cid('t-unlinked'),
        answer: 'yes',
      }),
      (e: unknown) => e instanceof ContractError && e.type === 'forbidden',
    );
  } finally {
    await w.cleanup();
  }
});
