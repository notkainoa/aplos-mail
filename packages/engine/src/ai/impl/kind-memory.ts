import type { LaneInput } from '../../ports/content';
import type { StoreReader } from '../../store/port';
import type { SqlValue } from '../../store/sql';
import type { Job } from '../jobs';
import { fromPerson, type DecidedBy, type TopicMatch, type Treatment } from '../record';
import { subjectShape } from '../decider/kind';
import type { KindDecision } from '../decider/types';

/**
 * The kind's last sure decision for the queue (RETHINK.md Part 1 item 4): on another conversation from the same sender
 * with the same subject shape, your newest correction, else the newest sure record a model made. A correction is the
 * owner's word for the whole kind, so the model records that followed it never stand in for it. Mail from people has
 * no kind.
 */

interface Row {
  job: Job;
  kind: string | null;
  section: string;
  treatment: Treatment;
  facts_json: string | null;
  topics_json: string | null;
  decided_by: DecidedBy;
  model: string | null;
  subject: string | null;
  [k: string]: SqlValue;
}

/** How many of the sender's latest sure records are looked through for the subject shape. */
const LOOK_BACK = 50;

function parsed<T>(json: string | null): T | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

function decisionOf(row: Row): KindDecision {
  const facts = parsed<{ name: string }[]>(row.facts_json)?.map(f => f.name);
  return {
    job: row.job,
    mailKind: row.kind,
    section: row.section,
    treatment: row.treatment,
    ...(facts?.length ? { facts } : {}),
    topics: parsed<TopicMatch[]>(row.topics_json),
    decidedBy: row.decided_by,
    model: row.model,
  };
}

export function lastOfKind(
  q: StoreReader,
  accountId: string,
  input: LaneInput,
  threadId: number,
): KindDecision | undefined {
  if (fromPerson(input)) return undefined;
  const sender = input.message.from?.address.trim().toLowerCase();
  if (!sender) return undefined;
  const shape = subjectShape(input.message.subject ?? '');
  if (!shape) return undefined;
  const rows = q.all<Row>(
    `SELECT r.job, r.kind, r.section, r.treatment, r.facts_json, r.topics_json, r.decided_by, r.model, m.subject
    FROM thread_record r JOIN threads t ON t.id = r.thread_id
    JOIN accounts a ON a.id = r.account_id
    JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from
    WHERE r.account_id = ? AND a.status <> 'removing'
      AND r.thread_id != ? AND r.sure = 1 AND lower(trim(m.from_addr)) = ?
      AND (r.decided_by = 'you' OR (r.decided_by IN ('decisions', 'thinking') AND r.model IS NOT NULL))
    ORDER BY r.decided_by = 'you' DESC, r.decided_at DESC, r.thread_id DESC LIMIT ${LOOK_BACK}`,
    accountId,
    threadId,
    sender,
  );
  const row = rows.find(r => subjectShape(r.subject ?? '') === shape);
  return row ? decisionOf(row) : undefined;
}
