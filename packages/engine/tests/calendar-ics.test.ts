import assert from 'node:assert/strict';
import test from 'node:test';
import { isIcsAttachment, MAX_ICS_BYTES, parseIcsInvite } from '../src/calendar/ics';
import { fromCalendarRsvp, toCalendarRsvp } from '../src/calendar/invite';

const enc = (s: string) => new TextEncoder().encode(s);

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
