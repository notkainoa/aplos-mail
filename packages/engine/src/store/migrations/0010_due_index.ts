import type { Migration } from '../migrate';

/*
 * `mail.db` schema 0010, additive (0001 to 0009 are frozen). Home's Needs-you pages read dated conversations
 * through this partial index in due order. Undated rows are not here: they page through `thread_record_home` in
 * Home order, so neither page sorts the whole section.
 */
const statements: string[] = [
  `CREATE INDEX IF NOT EXISTS thread_workflow_due_home ON thread_workflow(due_date, last_date DESC, thread_id DESC)
   WHERE due_date IS NOT NULL`,
];

export const migration0010: Migration = {
  version: 10,
  name: 'due_index',
  sql: statements.join(';\n') + ';\n',
};
