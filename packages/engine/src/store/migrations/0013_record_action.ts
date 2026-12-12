import type { Migration } from '../migrate';

/*
 * `mail.db` schema 0013 (0001 to 0012 are frozen). Stores the verified per-email primary action JSON (`action_json`)
 * on `thread_record` and `thread_record_history`, so Home can offer a concrete email-specific Space action (e.g.
 * "Open invite", "Check usage", "Add to calendar") instead of a fixed section-only button.
 */
const statements: string[] = [
  'ALTER TABLE thread_record ADD COLUMN action_json TEXT',
  'ALTER TABLE thread_record_history ADD COLUMN action_json TEXT',
];

export const migration0013: Migration = {
  version: 13,
  name: 'record_action',
  sql: statements.join(';\n') + ';\n',
};
