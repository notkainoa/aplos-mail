import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isIcsAttachment,
  MAX_ICS_BYTES,
  MAX_ICS_DEPTH,
  MAX_UID_LENGTH,
  parseIcsInvite,
} from '../src/calendar/ics';
import { fromCalendarRsvp, toCalendarRsvp } from '../src/calendar/invite';

const enc = (s: string) => new TextEncoder().encode(s);

function icsFixture(opts: {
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

test('parseIcsInvite extracts UID and METHOD across REQUEST, CANCEL, REPLY, and absent METHOD', () => {
  assert.deepEqual(parseIcsInvite(icsFixture({ uid: 'design-1@cal.example', method: 'REQUEST' })), {
    uid: 'design-1@cal.example',
    method: 'REQUEST',
  });
  assert.deepEqual(parseIcsInvite(icsFixture({ uid: 'design-1@cal.example', method: 'CANCEL' })), {
    uid: 'design-1@cal.example',
    method: 'CANCEL',
  });
  assert.deepEqual(parseIcsInvite(icsFixture({ uid: 'design-1@cal.example', method: 'REPLY' })), {
    uid: 'design-1@cal.example',
    method: 'REPLY',
  });
  assert.deepEqual(parseIcsInvite(icsFixture({ uid: 'design-plain@cal.example' })), {
    uid: 'design-plain@cal.example',
  });
});

test('parseIcsInvite unfolds RFC 5545 folded lines, handles parameters, case-insensitivity, BOM, and ignores VALARM/VTODO UIDs', () => {
  assert.deepEqual(
    parseIcsInvite(
      enc(
        '\uFEFF' +
          icsFixture({
            uid: 'long-folded-invite-uid-42@cal.example',
            method: 'request',
            fold: true,
            withAlarm: true,
          }),
      ),
    ),
    { uid: 'long-folded-invite-uid-42@cal.example', method: 'REQUEST' },
  );

  const paramAndNonEvent = [
    'begin:vcalendar',
    'begin:vtodo',
    'uid:todo-ignored@cal.example',
    'end:vtodo',
    'begin:vjournal',
    'uid:journal-ignored@cal.example',
    'end:vjournal',
    'begin:vevent',
    'begin:valarm',
    'uid:alarm-ignored@cal.example',
    'end:valarm',
    'uid;value=text;altrep="https://cal.example:8443/events/1":param-uid@cal.example',
    'method:should-be-ignored-inside-vevent',
    'end:vevent',
    'method:cancel',
    'end:vcalendar',
  ].join('\n');
  assert.deepEqual(parseIcsInvite(paramAndNonEvent), {
    uid: 'param-uid@cal.example',
    method: 'CANCEL',
  });
});

test('parseIcsInvite rejects empty, malformed, missing-UID, and oversized inputs', () => {
  assert.equal(parseIcsInvite(''), undefined);
  assert.equal(parseIcsInvite(new Uint8Array(0)), undefined);
  assert.equal(parseIcsInvite('not an ics file at all'), undefined);
  assert.equal(
    parseIcsInvite(
      'BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:   \r\nEND:VEVENT\r\nEND:VCALENDAR',
    ),
    undefined,
  );
  assert.equal(
    parseIcsInvite(
      'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:only-todo@cal.example\r\nEND:VTODO\r\nEND:VCALENDAR',
    ),
    undefined,
  );
  assert.equal(parseIcsInvite(new Uint8Array(MAX_ICS_BYTES + 1)), undefined);
});

test('parseIcsInvite rejects misnested, over-deep, and truncated/unclosed components in O(1) per line', () => {
  // Misnested END tags
  assert.equal(
    parseIcsInvite(
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:bad-nest@cal.example\r\nEND:VCALENDAR\r\nEND:VEVENT\r\n',
    ),
    undefined,
  );
  assert.equal(
    parseIcsInvite(
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:bad-alarm@cal.example\r\nBEGIN:VALARM\r\nEND:VEVENT\r\nEND:VALARM\r\nEND:VCALENDAR\r\n',
    ),
    undefined,
  );
  assert.equal(
    parseIcsInvite(
      'END:VCALENDAR\r\nBEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:stray-end@cal.example\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
    ),
    undefined,
  );

  // Truncated / unclosed VEVENT or VCALENDAR
  assert.equal(
    parseIcsInvite('BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:trunc-1@cal.example'),
    undefined,
  );
  assert.equal(
    parseIcsInvite(
      'BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:trunc-2@cal.example\r\nEND:VEVENT\r\n',
    ),
    undefined,
  );

  // Nesting depth cap: depth === MAX_ICS_DEPTH succeeds, depth === MAX_ICS_DEPTH + 1 rejects.
  const nestedAt = (depth: number) => {
    const extra = depth - 2; // VCALENDAR + VEVENT take 2 levels
    const opens = Array.from({ length: extra }, (_, i) => `BEGIN:X${i}`);
    const closes = Array.from({ length: extra }, (_, i) => `END:X${extra - 1 - i}`);
    return [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:depth-ok@cal.example',
      ...opens,
      ...closes,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
  };
  assert.deepEqual(parseIcsInvite(nestedAt(MAX_ICS_DEPTH)), { uid: 'depth-ok@cal.example' });
  assert.equal(parseIcsInvite(nestedAt(MAX_ICS_DEPTH + 1)), undefined);

  // Pathological attacker-sized payload with deep BEGIN flood rejects immediately.
  const hostile = 'BEGIN:X\n'.repeat(100_000) + 'END:Y\n'.repeat(100_000);
  assert.equal(parseIcsInvite(hostile), undefined);
});

test('parseIcsInvite unescapes RFC 5545 TEXT escapes on UID and enforces the UID length cap', () => {
  assert.deepEqual(
    parseIcsInvite(
      icsFixture({
        uid: String.raw`team\,sync\;1\\2\nline2\Nline3\\n-lit@cal.example`,
        method: 'REQUEST',
      }),
    ),
    {
      uid: 'team,sync;1\\2\nline2\nline3\\n-lit@cal.example',
      method: 'REQUEST',
    },
  );
  const exact = 'u'.repeat(MAX_UID_LENGTH);
  assert.deepEqual(parseIcsInvite(icsFixture({ uid: exact })), { uid: exact });
  assert.equal(parseIcsInvite(icsFixture({ uid: 'u'.repeat(MAX_UID_LENGTH + 1) })), undefined);
});

test('parseIcsInvite extracts and normalizes RECURRENCE-ID across UTC, TZID, DATE, and floating forms', () => {
  assert.deepEqual(
    parseIcsInvite(
      icsFixture({
        uid: 'series-1@cal.example',
        method: 'REQUEST',
        recurrenceIdLine: 'RECURRENCE-ID:20261110T170000Z',
      }),
    ),
    {
      uid: 'series-1@cal.example',
      method: 'REQUEST',
      recurrenceId: '20261110T170000Z',
    },
  );
  // Winter EST (UTC-5)
  assert.deepEqual(
    parseIcsInvite(
      icsFixture({
        uid: 'series-1@cal.example',
        method: 'REQUEST',
        recurrenceIdLine: 'RECURRENCE-ID;TZID=America/New_York:20261110T120000',
      }),
    ),
    {
      uid: 'series-1@cal.example',
      method: 'REQUEST',
      recurrenceId: '20261110T170000Z',
    },
  );
  // Summer PDT (UTC-7) with quoted TZID and extra quoted parameter containing `;`
  assert.deepEqual(
    parseIcsInvite(
      icsFixture({
        uid: 'series-1@cal.example',
        method: 'CANCEL',
        recurrenceIdLine: 'RECURRENCE-ID;X-NOTE="a;b:c";TZID="America/Los_Angeles":20260710T090000',
      }),
    ),
    {
      uid: 'series-1@cal.example',
      method: 'CANCEL',
      recurrenceId: '20260710T160000Z',
    },
  );
  // All-day DATE and floating local time
  assert.deepEqual(
    parseIcsInvite(
      icsFixture({
        uid: 'allday-1@cal.example',
        recurrenceIdLine: 'RECURRENCE-ID;VALUE=DATE:20261110',
      }),
    ),
    { uid: 'allday-1@cal.example', recurrenceId: '20261110' },
  );
  assert.deepEqual(
    parseIcsInvite(
      icsFixture({
        uid: 'float-1@cal.example',
        recurrenceIdLine: 'RECURRENCE-ID:20261110T090000',
      }),
    ),
    { uid: 'float-1@cal.example', recurrenceId: '20261110T090000' },
  );
  // Unresolvable TZID or malformed RECURRENCE-ID rejects instead of falling back to master/series.
  assert.equal(
    parseIcsInvite(
      icsFixture({
        uid: 'series-1@cal.example',
        recurrenceIdLine: 'RECURRENCE-ID;TZID=Mars/Olympus:20261110T120000',
      }),
    ),
    undefined,
  );
  assert.equal(
    parseIcsInvite(
      icsFixture({
        uid: 'series-1@cal.example',
        recurrenceIdLine: 'RECURRENCE-ID:20261399T000000Z',
      }),
    ),
    undefined,
  );
});

test('isIcsAttachment identifies iCalendar MIME types and .ics filenames', () => {
  assert.equal(isIcsAttachment('text/calendar', undefined), true);
  assert.equal(isIcsAttachment('TEXT/CALENDAR; charset=UTF-8; method=REQUEST', 'part'), true);
  assert.equal(isIcsAttachment('application/ics', undefined), true);
  assert.equal(isIcsAttachment('application/octet-stream', 'invite.ICS'), true);
  assert.equal(isIcsAttachment('application/pdf', 'agenda.pdf'), false);
  assert.equal(isIcsAttachment(null, null), false);
});

test('RSVP answer mapping converts between panel words and calendar responses', () => {
  assert.equal(toCalendarRsvp('yes'), 'accepted');
  assert.equal(toCalendarRsvp('maybe'), 'tentative');
  assert.equal(toCalendarRsvp('no'), 'declined');
  assert.equal(fromCalendarRsvp('accepted'), 'yes');
  assert.equal(fromCalendarRsvp('tentative'), 'maybe');
  assert.equal(fromCalendarRsvp('declined'), 'no');
  assert.equal(fromCalendarRsvp('needsAction'), undefined);
  assert.equal(fromCalendarRsvp(undefined), undefined);
});
