import type { Migration } from '../migrate';

/*
 * `mail.db` schema 0009, additive (0001 to 0008 are frozen). `thread_record.last_date` copies the thread's `last_date`
 * (eng-ai's `threads` hook keeps it equal, as the store keeps `thread_workflow.last_date`), so Home reads one section
 * newest first from an index instead of joining and sorting every record for each page.
 */
const statements: string[] = [
  `ALTER TABLE thread_record ADD COLUMN last_date INTEGER NOT NULL DEFAULT 0`,
  `UPDATE thread_record SET last_date = (SELECT t.last_date FROM threads t WHERE t.id = thread_record.thread_id)`,
  `CREATE INDEX thread_record_home ON thread_record(section, last_date DESC, thread_id DESC)`,
];

export const migration0009: Migration = {
  version: 9,
  name: 'record_home',
  sql: statements.join(';\n') + ';\n',
};
