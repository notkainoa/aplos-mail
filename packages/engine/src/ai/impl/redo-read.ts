import type { Conversation } from '../../blocks/resolve';
import { FLAG } from '../../store/commit';
import type { StoreReader } from '../../store/port';
import type { DecidedBy, RecordWrite } from '../record';

/** One stored record, as the record write that would put it back and as the conversation the resolver reads. */
export interface StoredRecord {
  id: string;
  write: RecordWrite;
  conversation: Conversation;
  /** The newest live non-Trash/non-Spam inbound message remote id, when loaded for rule evaluation. */
  messageRemoteId?: string;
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
  action_json: string | null;
  why: string;
  topics_json: string | null;
  confidence: number | null;
  sure: number;
  decided_by: DecidedBy;
  model: string | null;
  sender: string | null;
  date: number | null;
  message_remote_id: string | null;
  account: string;
  sent_to: number | null;
  reply_status: string | null;
  in_inbox: number;
  last_live_from_me: number | null;
  last_inbound_date: number | null;
  labels: string | null;
}

const LABEL_SEP = '\u001f';

const NOT_BINNED = `NOT EXISTS (SELECT 1 FROM message_folders mf2 JOIN folders f2 ON f2.id = mf2.folder_id
  WHERE mf2.message_id = m2.id AND f2.role IN ('trash', 'spam', 'junk'))`;

const LIVE_INBOUND_ID = `coalesce(
  (SELECT m2.id FROM messages m2
    WHERE m2.thread_id = t.id AND (m2.flags & ${FLAG.fromMe | FLAG.draft}) = 0 AND ${NOT_BINNED}
    ORDER BY m2.internal_date DESC, m2.id DESC LIMIT 1),
  (SELECT m2.id FROM messages m2
    WHERE m2.thread_id = t.id AND (m2.flags & ${FLAG.draft}) = 0 AND (m2.flags & ${FLAG.fromMe}) <> 0 AND ${NOT_BINNED}
      AND EXISTS (SELECT 1 FROM message_folders mf3 JOIN folders f3 ON f3.id = mf3.folder_id
        WHERE mf3.message_id = m2.id AND f3.role = 'inbox')
      AND EXISTS (SELECT 1 FROM json_each(m2.to_json) tj
        WHERE lower(trim(coalesce(m2.from_addr, ''))) = lower(trim(a.address))
          AND lower(trim(coalesce(json_extract(tj.value, '$.address'), ''))) = lower(trim(a.address)))
    ORDER BY m2.internal_date DESC, m2.id DESC LIMIT 1)
)`;

const SELECT_COLS = `SELECT r.thread_id, t.account_id, t.remote_id, r.decided_from, r.job, r.kind, r.section, r.treatment, r.short,
  r.facts_json, r.action_json, r.why, r.topics_json, r.confidence, r.sure, r.decided_by, r.model,
  m.remote_id AS message_remote_id, m.from_addr AS sender, m.date, a.address AS account, c.sent_to, w.reply_status,
  EXISTS (SELECT 1 FROM thread_folders tf JOIN folders f ON f.id = tf.folder_id
    WHERE tf.thread_id = t.id AND f.role = 'inbox') AS in_inbox,
  (SELECT (lm.flags & 16) <> 0 FROM messages lm
    WHERE lm.thread_id = t.id AND (lm.flags & 8) = 0
      AND NOT EXISTS (SELECT 1 FROM message_folders lmf JOIN folders lf ON lf.id = lmf.folder_id
        WHERE lmf.message_id = lm.id AND lf.role IN ('trash', 'spam'))
    ORDER BY lm.internal_date DESC, lm.id DESC LIMIT 1) AS last_live_from_me,
  t.last_inbound_date,
  (SELECT group_concat(f.name, char(31)) FROM message_folders mf JOIN folders f ON f.id = mf.folder_id
    WHERE mf.message_id = m.id) AS labels
FROM thread_record r JOIN threads t ON t.id = r.thread_id JOIN accounts a ON a.id = t.account_id`;

const TAIL_JOINS = `LEFT JOIN correspondents c ON c.account_id = t.account_id AND c.address = lower(trim(m.from_addr))
LEFT JOIN thread_workflow w ON w.thread_id = r.thread_id`;

/** Every record with the fixed facts of the email it was decided from, in one pass (Part 3 item 33). */
const ALL = `${SELECT_COLS}
LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from
${TAIL_JOINS} ORDER BY r.thread_id`;

/**
 * The stored records for rule evaluation, paired with each thread's newest non-Trash/non-Spam inbound message
 * (a corrected thread keeps `r.decided_from` pinned to an older email, so rules must read the live inbound one).
 */
const OF = `${SELECT_COLS}
JOIN messages m ON m.id = ${LIVE_INBOUND_ID}
${TAIL_JOINS} WHERE t.account_id || ':' || t.remote_id IN (SELECT value FROM json_each(?)) ORDER BY r.thread_id`;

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
    action: parsed<RecordWrite['action']>(r.action_json),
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
      awaitingReply:
        r.reply_status === 'awaitingReply' ||
        (r.reply_status === null &&
          r.in_inbox === 1 &&
          r.last_inbound_date !== null &&
          r.last_live_from_me === 1),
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
    try {
      const write = writeOf(r);
      out.push({
        id: String(r.thread_id),
        write,
        conversation: conversationOf(r, write),
        ...(typeof r.message_remote_id === 'string'
          ? { messageRemoteId: r.message_remote_id }
          : {}),
      });
    } catch {
      // One corrupt row (e.g. invalid JSON in facts_json/topics_json) never aborts the rest of the batch.
    }
  }
  return out;
}
