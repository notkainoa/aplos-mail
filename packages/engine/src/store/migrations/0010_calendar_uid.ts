import type { Migration } from '../migrate';

/*
 * `mail.db` schema 0010, additive (0001 to 0009 are frozen). `events.ical_uid` stores the iCalendar UID (Google
 * `iCalUID`, CalDAV `UID`, Graph `iCalUId`) so a mail conversation carrying a local ICS invite matches its stored
 * calendar event by index instead of scanning event JSON. Backfills existing Google event rows from `data.iCalUID`.
 */
const statements: string[] = [
  `ALTER TABLE events ADD COLUMN ical_uid TEXT`,
  `UPDATE events
   SET ical_uid = CASE WHEN json_valid(data) THEN json_extract(data, '$.iCalUID') END
   WHERE CASE
     WHEN json_valid(data) THEN typeof(json_extract(data, '$.iCalUID')) = 'text' AND json_extract(data, '$.iCalUID') <> ''
     ELSE 0
   END`,
  `CREATE INDEX events_ical_uid ON events(calendar_id, ical_uid) WHERE ical_uid IS NOT NULL`,
];

export const migration0010: Migration = {
  version: 10,
  name: 'calendar_uid',
  sql: statements.join(';\n') + ';\n',
};
