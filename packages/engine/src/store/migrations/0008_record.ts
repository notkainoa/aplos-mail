import type { Migration } from '../migrate';

/*
 * `mail.db` schema 0008, additive (0001 to 0007 are frozen). `thread_record` is the core's record for one conversation
 * (RETHINK.md Part 3 item 31): one row per thread, so a conversation can never sit in two sections. Every earlier
 * decision moves to `thread_record_history` when a new one replaces it. Both cascade from the thread and the account.
 * Message ids are remote ids, not rowids, so deleting a message never drops the record it was decided from. Only the
 * `record` lane kind writes them (eng-ai, `ai/record.ts`), inside `store.commit`.
 */
const fields = `job TEXT NOT NULL CHECK (job IN ('ask','update','read','newPerson','record','other')),
kind TEXT,section TEXT NOT NULL,
treatment TEXT NOT NULL CHECK (treatment IN ('line','brief','full','hidden')),
short TEXT,facts_json TEXT,why TEXT NOT NULL,topics_json TEXT,confidence REAL,sure INTEGER NOT NULL,
decided_by TEXT NOT NULL CHECK (decided_by IN ('you','facts','decisions','thinking')),model TEXT,
decided_at INTEGER NOT NULL`;

const statements: string[] = [
  `CREATE TABLE thread_record(thread_id INTEGER PRIMARY KEY REFERENCES threads ON DELETE CASCADE,
account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,decided_from TEXT NOT NULL,seen_upto TEXT,
${fields}) STRICT`,
  `CREATE TABLE thread_record_history(id INTEGER PRIMARY KEY,
thread_id INTEGER NOT NULL REFERENCES threads ON DELETE CASCADE,
account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,decided_from TEXT NOT NULL,seen_upto TEXT,
${fields},replaced_at INTEGER NOT NULL) STRICT`,
  `CREATE INDEX thread_record_history_thread ON thread_record_history(thread_id, id)`,
];

export const migration0008: Migration = {
  version: 8,
  name: 'record',
  sql: statements.join(';\n') + ';\n',
};
