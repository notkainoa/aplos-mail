import { parseArgs, type EngineMethodName, type Input, type Output } from '@aplos/contract';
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

export const enc = (s: string) => new TextEncoder().encode(s);

export const cid = (t: string) => `${ACCOUNT}:${t}`;

export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>(r => setImmediate(r));
}

export function icsFixture(opts: {
  uid: string;
  method?: string;
  recurrenceIdLine?: string;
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
    ...(opts.recurrenceIdLine ? [opts.recurrenceIdLine] : []),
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

export interface FakeEventSpec {
  calendarRemoteId?: string;
  remoteId: string;
  masterRemoteId?: string;
  recurrenceId?: string;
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

export function makeEventFacts(spec: FakeEventSpec): EventFacts {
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
    ...(spec.masterRemoteId ? { masterRemoteId: spec.masterRemoteId } : {}),
    ...(spec.recurrenceId
      ? { recurrenceId: spec.recurrenceId, instance: 'exception' as const }
      : {}),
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

export async function createInviteWorld() {
  const file = tempDb();
  const clock = manualClock();
  const store = openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const log = createLogger({ sink: { write: () => undefined }, salt: 'inv', clock });
  const parts = memoryAttachmentFiles();
  const networkAttachmentCalls: string[] = [];
  const fakeEvents = new Map<string, FakeEventSpec>();
  const rsvpCalls: {
    remoteId: string;
    recurrenceId?: string;
    response: string;
    notify: boolean;
    scope: string;
  }[] = [];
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
        ...(ref.recurrenceId ? { recurrenceId: ref.recurrenceId } : {}),
        response,
        notify: opts.notify,
        scope: ref.scope,
      });
      if (rsvpResultOverride) return rsvpResultOverride();
      const targetRemote =
        ref.scope === 'occurrence' && ref.recurrenceId
          ? `${ref.remoteId}_${ref.recurrenceId}`
          : ref.remoteId;
      const key = `${ref.calendarRemoteId}/${targetRemote}`;
      const spec = fakeEvents.get(key) ?? fakeEvents.get(`${ref.calendarRemoteId}/${ref.remoteId}`);
      if (!spec) return { kind: 'saved', upserts: [], removals: [] };
      const updated: FakeEventSpec = { ...spec, myResponse: response, etag: '"v2"' };
      fakeEvents.set(`${ref.calendarRemoteId}/${spec.remoteId}`, updated);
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
    size?: number;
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
              size: opts.size ?? opts.cachedContent?.length ?? 256,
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
