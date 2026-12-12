import type { Migration } from '../migrate';

/*
 * `mail.db` schema 0012 (0001 to 0011 are frozen). A correction copied to another conversation of its kind is not the
 * plain facts' fallback: `decided_by` gains `kind`, so a flag or label change on the same email leaves it in place
 * while a newer inbound email still decides the conversation again. SQLite cannot widen 0008's CHECK in place, so both
 * record tables are rebuilt inside the migration transaction; existing copies made before this schema are converted.
 */
const decisionFields = `job TEXT NOT NULL CHECK (job IN ('ask','update','read','newPerson','record','other')),
kind TEXT,section TEXT NOT NULL,
treatment TEXT NOT NULL CHECK (treatment IN ('line','brief','full','hidden')),
short TEXT,facts_json TEXT,why TEXT NOT NULL,topics_json TEXT,confidence REAL,sure INTEGER NOT NULL,
decided_by TEXT NOT NULL CHECK (decided_by IN ('you','facts','kind','decisions','thinking')),model TEXT,
decided_at INTEGER NOT NULL`;

const recordCols = `thread_id, account_id, decided_from, seen_upto, job, kind, section, treatment, short, facts_json,
why, topics_json, confidence, sure, decided_by, model, decided_at, last_date`;
const historyCols = `id, thread_id, account_id, decided_from, seen_upto, job, kind, section, treatment, short,
facts_json, why, topics_json, confidence, sure, decided_by, model, decided_at, replaced_at`;

const statements: string[] = [
  `CREATE TABLE thread_record_next(thread_id INTEGER PRIMARY KEY REFERENCES threads ON DELETE CASCADE,
account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,decided_from TEXT NOT NULL,seen_upto TEXT,
${decisionFields},last_date INTEGER NOT NULL DEFAULT 0) STRICT`,
  `INSERT INTO thread_record_next(${recordCols}) SELECT ${recordCols} FROM thread_record`,
  'DROP TABLE thread_record',
  'ALTER TABLE thread_record_next RENAME TO thread_record',
  `CREATE INDEX thread_record_home ON thread_record(section, last_date DESC, thread_id DESC)`,
  `CREATE TABLE thread_record_history_next(id INTEGER PRIMARY KEY,
thread_id INTEGER NOT NULL REFERENCES threads ON DELETE CASCADE,
account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,decided_from TEXT NOT NULL,seen_upto TEXT,
${decisionFields},replaced_at INTEGER NOT NULL) STRICT`,
  `INSERT INTO thread_record_history_next(${historyCols}) SELECT ${historyCols} FROM thread_record_history`,
  'DROP TABLE thread_record_history',
  'ALTER TABLE thread_record_history_next RENAME TO thread_record_history',
  `CREATE INDEX thread_record_history_thread ON thread_record_history(thread_id, id)`,
  `UPDATE thread_record SET decided_by = 'kind'
   WHERE decided_by = 'facts' AND why = 'You moved one of this kind here.'`,
  `UPDATE thread_record_history SET decided_by = 'kind'
   WHERE decided_by = 'facts' AND why = 'You moved one of this kind here.'`,
];

export const migration0012: Migration = {
  version: 12,
  name: 'record_kind',
  sql: statements.join(';\n') + ';\n',
};
