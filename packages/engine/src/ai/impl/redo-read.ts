import type { Conversation } from '../../blocks/resolve';
import type { StoreReader } from '../../store/port';
import type { DecidedBy, RecordWrite } from '../record';

/** One stored record, as the record write that would put it back and as the conversation the resolver reads. */
export interface StoredRecord {
  id: string;
  write: RecordWrite;
  conversation: Conversation;
}

interface Row {
  [k: string]: string | number | null;
  thread_id: number;
  account_id: string;
  remote_id: string;
  decided_from: string;
  job: RecordWrite['job'];
  kind: string | null;
  section: string;
  treatment: RecordWrite['treatment'];
  short: string | null;
  facts_json: string | null;
  why: string;
  topics_json: string | null;
  confidence: number | null;
  sure: number;
  decided_by: DecidedBy;
  model: string | null;
  sender: string | null;
  date: number | null;
  account: string;
  sent_to: number | null;
  reply_status: string | null;
  labels: string | null;
}

const LABEL_SEP = '\u001f';

const SELECT = `SELECT r.thread_id, t.account_id, t.remote_id, r.decided_from, r.job, r.kind, r.section, r.treatment, r.short,
  r.facts_json, r.why, r.topics_json, r.confidence, r.sure, r.decided_by, r.model,
  m.from_addr AS sender, m.date, a.address AS account, c.sent_to, w.reply_status,
  (SELECT group_concat(f.name, char(31)) FROM message_folders mf JOIN folders f ON f.id = mf.folder_id
    WHERE mf.message_id = m.id) AS labels
FROM thread_record r JOIN threads t ON t.id = r.thread_id JOIN accounts a ON a.id = t.account_id
LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from
LEFT JOIN correspondents c ON c.account_id = t.account_id AND c.address = lower(trim(m.from_addr))
LEFT JOIN thread_workflow w ON w.thread_id = r.thread_id`;

/** Every record with the fixed facts of the email it was decided from, in one pass (Part 3 item 33). */
const ALL = `${SELECT} ORDER BY r.thread_id`;

/** The same, for the conversations named (`<account>:<remote thread>`). */
const OF = `${SELECT} WHERE t.account_id || ':' || t.remote_id IN (SELECT value FROM json_each(?)) ORDER BY r.thread_id`;

const parsed = <T>(json: string | null): T | null => (json ? (JSON.parse(json) as T) : null);

function writeOf(r: Row): RecordWrite {
  return {
    kind: 'record',
    accountId: r.account_id,
    remoteThreadId: r.remote_id,
    decidedFrom: r.decided_from,
    job: r.job,
    mailKind: r.kind,
    section: r.section,
    treatment: r.treatment,
    short: r.short,
    facts: parsed<RecordWrite['facts']>(r.facts_json),
    why: r.why,
    topics: parsed<RecordWrite['topics']>(r.topics_json),
    confidence: r.confidence,
    sure: r.sure === 1,
    decidedBy: r.decided_by,
    model: r.model,
  };
}

function conversationOf(r: Row, w: RecordWrite): Conversation {
  const { job, mailKind, topics, section, treatment, facts, decidedBy } = w;
  return {
    record: { job, mailKind, topics, section, treatment, facts, decidedBy },
    facts: {
      sender: r.sender ?? '',
      account: r.account,
      labels: r.labels ? r.labels.split(LABEL_SEP) : [],
      date: r.date ?? 0,
      writtenTo: (r.sent_to ?? 0) > 0,
      awaitingReply: r.reply_status === 'awaitingReply',
    },
  };
}

export function readRecords(q: StoreReader): StoredRecord[] {
  return recordsOf(q.iterate<Row>(ALL));
}

/** The stored records of these conversations; one with no record is left out. */
export function readRecordsOf(q: StoreReader, conversationIds: readonly string[]): StoredRecord[] {
  return conversationIds.length
    ? recordsOf(q.iterate<Row>(OF, JSON.stringify(conversationIds)))
    : [];
}

function recordsOf(rows: Iterable<Row>): StoredRecord[] {
  const out: StoredRecord[] = [];
  for (const r of rows) {
    const write = writeOf(r);
    out.push({ id: String(r.thread_id), write, conversation: conversationOf(r, write) });
  }
  return out;
}
