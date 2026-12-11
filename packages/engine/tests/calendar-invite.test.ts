import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getMethod,
  parseArgs,
  type EngineMethodName,
  type Input,
  type Output,
} from '@aplos/contract';
import { ContractError } from '@aplos/contract/contract-error';
import { createCalendarPort } from '../src/calendar/write-port';
import { createLogger } from '../src/diag/log';
import { createEngine, laneExtensions } from '../src/index';
import type {
  AccountActorHost,
  AdapterContext,
  CalendarAdapter,
  CalendarWriteResult,
  EventFacts,
  ProviderAdapter,
} from '../src/ports';
import { openStore, type AttachmentFiles } from '../src/store';
import { eventFactWrites } from '../src/sync/calendar-facts';
import { manualClock } from './runtime.helpers';
import { ACCOUNT, T0, accountWrite, folderWrites, msg, tempDb } from './store/helpers';

// S1 Invite / Mail-to-Event Link: local-only ICS UID+METHOD parsing, calendar UID sync persistence,
// `record.invite` on Record/get & Record/home, and `Record/rsvp` through existing `calendarHolds`.

const enc = (s: string) => new TextEncoder().encode(s);
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>(r => setImmediate(r));
};

function icsFixture(opts: {
  uid: string;
  method?: string;
  fold?: boolean;
  withAlarm?: boolean;
}): string {
  const uidLine = opts.fold
    ? `UID:${opts.uid.slice(0, 8)}\r\n ${opts.uid.slice(8, 16)}\r\n\t${opts.uid.slice(16)}`
    : `UID:${opts.uid}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Aplos Test//Synthetic//EN',
    ...(opts.method ? [`METHOD:${opts.method}`] : []),
    'BEGIN:VEVENT',
    ...(opts.withAlarm
      ? ['BEGIN:VALARM', 'ACTION:DISPLAY', 'UID:alarm-should-be-ignored@cal.example', 'END:VALARM']
      : []),
    uidLine,
    'SUMMARY:Design review',
    'DTSTART:20261110T170000Z',
    'DTEND:20261110T174500Z',
    'ORGANIZER;CN="Noor":mailto:noor@team.example',
    'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:owner@mail.example',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ];
  return lines.join('\r\n');
}

// --------------------------------------------------------------------------- Integration harness

interface FakeEventSpec {
  calendarRemoteId?: string;
  remoteId: string;
  uid: string;
  title?: string;
  status?: 'confirmed' | 'tentative' | 'cancelled';
  myResponse?: 'needsAction' | 'accepted' | 'declined' | 'tentative';
  organizerIsSelf?: boolean;
  includeSelfAttendee?: boolean;
  startUtc?: number;
  endUtc?: number;
  location?: string;
  conference?: { url: string; label?: string };
  etag?: string;
}

function makeEventFacts(spec: FakeEventSpec): EventFacts {
  const startUtc = spec.startUtc ?? T0 + 2 * 86_400_000;
  const endUtc = spec.endUtc ?? startUtc + 45 * 60_000;
  const organizerIsSelf = spec.organizerIsSelf ?? false;
  const includeSelf = spec.includeSelfAttendee ?? true;
  const myResponse = spec.myResponse ?? 'needsAction';
  const organizer = organizerIsSelf
    ? { email: 'owner@mail.example', displayName: 'Owner', self: true }
    : { email: 'noor@team.example', displayName: 'Noor', self: false };
  const attendees = [
    {
      email: 'noor@team.example',
      displayName: 'Noor',
      responseStatus: 'accepted',
      organizer: !organizerIsSelf,
      self: false,
    },
    ...(includeSelf
      ? [
          {
            email: 'owner@mail.example',
            displayName: 'Owner',
            responseStatus: myResponse,
            organizer: organizerIsSelf,
            self: true,
          },
        ]
      : []),
  ];
  const raw = JSON.stringify({
    id: spec.remoteId,
    iCalUID: spec.uid,
    etag: spec.etag ?? '"v1"',
    status: spec.status ?? 'confirmed',
    summary: spec.title ?? 'Design review',
    start: { dateTime: new Date(startUtc).toISOString() },
    end: { dateTime: new Date(endUtc).toISOString() },
    ...(spec.location ? { location: spec.location } : {}),
    ...(spec.conference
      ? {
          conferenceData: {
            entryPoints: [{ uri: spec.conference.url, label: spec.conference.label }],
          },
        }
      : {}),
    organizer,
    attendees,
  });
  return {
    calendarRemoteId: spec.calendarRemoteId ?? 'primary',
    remoteId: spec.remoteId,
    etag: spec.etag ?? '"v1"',
    uid: spec.uid,
    summary: spec.title ?? 'Design review',
    location: spec.location ?? '',
    description: '',
    start: { type: 'utc', utc: startUtc },
    end: { type: 'utc', utc: endUtc },
    allDay: false,
    attendees: attendees.map(a => ({
      address: a.email,
      name: a.displayName,
      response: a.responseStatus as 'needsAction' | 'accepted' | 'declined' | 'tentative',
      organizer: a.organizer,
      self: a.self,
    })),
    status: spec.status ?? 'confirmed',
    organizerIsSelf,
    canEditShared: false,
    raw,
  };
}

function memoryAttachmentFiles() {
  const files = new Map<string, Uint8Array>();
  const reads: string[] = [];
  const port: AttachmentFiles = {
    async write(_accountId, _remoteId, remotePart, data) {
      const path = `cached/${remotePart}`;
      files.set(path, data.slice());
      return path;
    },
    async read(path) {
      reads.push(path);
      return files.get(path)?.slice();
    },
    async remove(path) {
      files.delete(path);
    },
    async usage() {
      return [...files.values()].reduce((n, b) => n + b.byteLength, 0);
    },
  };
  return { port, files, reads };
}

async function createInviteWorld() {
  const file = tempDb();
  const clock = manualClock();
  const store = openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const log = createLogger({ sink: { write: () => undefined }, salt: 'inv', clock });
  const parts = memoryAttachmentFiles();
  const networkAttachmentCalls: string[] = [];
  const fakeEvents = new Map<string, FakeEventSpec>();
  const rsvpCalls: { remoteId: string; response: string; notify: boolean; scope: string }[] = [];
  let rsvpResultOverride: (() => Promise<CalendarWriteResult>) | undefined;
  let commitSeq = 0;

  const adapter: CalendarAdapter = {
    budget: 'gcal',
    plan: () => [],
    listCalendars: async () => ({
      calendars: [],
      removed: [],
      nextState: { scope: 'calendars', generation: 1, updatedAt: clock.now() },
      costUnits: 0,
    }),
    syncStep: async (_cal, state) => ({
      upserts: [],
      removals: [],
      nextState: state,
      done: true,
      costUnits: 0,
    }),
    put: async () => ({ kind: 'saved', upserts: [], removals: [] }),
    remove: async () => ({ kind: 'saved', upserts: [], removals: [] }),
    rsvp: async (ref, response, opts) => {
      rsvpCalls.push({
        remoteId: ref.remoteId,
        response,
        notify: opts.notify,
        scope: ref.scope,
      });
      if (rsvpResultOverride) return rsvpResultOverride();
      const key = `${ref.calendarRemoteId}/${ref.remoteId}`;
      const spec = fakeEvents.get(key);
      if (!spec) return { kind: 'saved', upserts: [], removals: [] };
      const updated: FakeEventSpec = { ...spec, myResponse: response, etag: '"v2"' };
      fakeEvents.set(key, updated);
      return { kind: 'saved', upserts: [makeEventFacts(updated)], removals: [] };
    },
  };

  const calendarPort = createCalendarPort(accountId => {
    if (accountId !== ACCOUNT) return undefined;
    return {
      adapter: { calendar: adapter } as unknown as ProviderAdapter,
      store,
      newId: () => `cal-write-${++commitSeq}`,
      writeRefused: () => false,
      context: () =>
        ({
          account: {
            id: ACCOUNT,
            provider: 'google',
            address: 'owner@mail.example',
            grantedScopes: ['https://www.googleapis.com/auth/calendar.events'],
          },
        }) as unknown as AdapterContext,
    };
  });

  const accounts = {
    attachment: (account: string, ref: { remoteMessageId: string; part: string }) => {
      networkAttachmentCalls.push(`${account}/${ref.remoteMessageId}/${ref.part}`);
      return Promise.reject(new Error('network attachment fetch must never be called'));
    },
  } as unknown as AccountActorHost;

  store.commit({
    opId: 'init-world',
    origin: 'sync',
    writes: [
      { ...accountWrite },
      ...folderWrites,
      {
        kind: 'calendar',
        accountId: ACCOUNT,
        remoteId: 'primary',
        name: 'Primary',
        primary: true,
        hidden: false,
        readOnly: false,
        selected: true,
      },
      {
        kind: 'calendar',
        accountId: ACCOUNT,
        remoteId: 'readonly-cal',
        name: 'Team Holidays',
        primary: false,
        hidden: false,
        readOnly: true,
        selected: true,
      },
    ],
  });

  const engine = await createEngine({
    store,
    clock,
    log,
    ports: {
      accounts,
      attachmentFiles: parts.port,
      calendar: calendarPort,
    },
    validate: parseArgs as (m: string, a: unknown) => unknown,
  });
  const window = engine.connect();
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    window.call(method, args) as Promise<Output<M>>;

  function seedEvent(spec: FakeEventSpec) {
    const cal = spec.calendarRemoteId ?? 'primary';
    fakeEvents.set(`${cal}/${spec.remoteId}`, spec);
    const facts = makeEventFacts(spec);
    store.commit({
      opId: `ev-${cal}-${spec.remoteId}-${++commitSeq}`,
      origin: 'sync',
      writes: eventFactWrites(ACCOUNT, cal, { upserts: [facts], removals: [] }),
    });
  }

  function seedMailWithIcs(opts: {
    threadId: string;
    messageId: string;
    minutes?: number;
    partId?: string;
    name?: string;
    mime?: string;
    cachedContent?: string;
    state?: 'absent' | 'fetching' | 'present';
  }) {
    const partId = opts.partId ?? 'p-ics';
    const state = opts.state ?? (opts.cachedContent !== undefined ? 'present' : 'absent');
    const path = `cached/${opts.messageId}-${partId}`;
    if (opts.cachedContent !== undefined) parts.files.set(path, enc(opts.cachedContent));
    store.commit({
      opId: `mail-${opts.messageId}-${++commitSeq}`,
      origin: 'sync',
      writes: [
        msg(opts.messageId, opts.threadId, opts.minutes ?? 1),
        {
          kind: 'attachments',
          accountId: ACCOUNT,
          remoteId: opts.messageId,
          list: [
            {
              remotePart: partId,
              name: opts.name ?? 'invite.ics',
              mime: opts.mime ?? 'text/calendar',
              size: opts.cachedContent?.length ?? 256,
              inline: false,
            },
          ],
        },
        ...(state !== 'absent'
          ? [
              {
                kind: 'attachmentState' as const,
                accountId: ACCOUNT,
                remoteId: opts.messageId,
                remotePart: partId,
                state,
                ...(state === 'present' ? { path } : {}),
              },
            ]
          : []),
      ],
    });
  }

  return {
    engine,
    store,
    clock,
    call,
    parts,
    networkAttachmentCalls,
    rsvpCalls,
    seedEvent,
    seedMailWithIcs,
    setRsvpOverride: (fn: (() => Promise<CalendarWriteResult>) | undefined) => {
      rsvpResultOverride = fn;
    },
    cleanup: async () => {
      await engine.close();
      file.cleanup();
    },
  };
}

const cid = (t: string) => `${ACCOUNT}:${t}`;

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
