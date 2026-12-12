import type { ChangedThread, CommitExtension, CommitExtensionTx } from '../store/port';
import { StoreError } from '../store/port';
import type { LaneInput } from '../ports/content';
import { visible } from '../views/compile';
import { jobFor, type Job } from './jobs';

declare module '../store/port' {
  interface ExtensionWrites {
    record: RecordWrite;
    correction: CorrectionWrite;
    recordRestore: RecordRestoreWrite;
  }
}

export type Treatment = 'line' | 'brief' | 'full' | 'hidden';
/** `you` is a correction, `facts` the no-model sorter, `kind` a correction inherited by kind, `decisions` and `thinking` the two models. */
export type DecidedBy = 'you' | 'facts' | 'kind' | 'decisions' | 'thinking';

export interface RecordFact {
  name: string;
  value: string;
}

export type RecordActionKind = 'reply' | 'nudge' | 'done' | 'link' | 'attachment' | 'calendar';

export interface RecordAction {
  kind: RecordActionKind;
  label: string;
  url?: string;
}

export interface TopicMatch {
  topic: string;
  sure: boolean;
}

/**
 * The record for one conversation (RETHINK.md Part 3 item 31), written over the current one. A different decision
 * moves the current one to `thread_record_history`; the same decision from a newer email only moves `decidedFrom`;
 * an identical write changes nothing.
 */
export interface RecordWrite {
  kind: 'record';
  accountId: string;
  remoteThreadId: string;
  /** Remote id of the email it was decided from (the newest one, Part 1 item 13). */
  decidedFrom: string;
  /** Remote id of the last email the owner saw; absent keeps the stored one, `null` clears it. */
  seenUpTo?: string | null;
  job: Job;
  /** The kind of machine mail ("one shop's shipping notices"); none for mail from people. */
  mailKind?: string | null;
  section: string;
  treatment: Treatment;
  short?: string | null;
  /** For a brief: each fact the treatment file names, with its value copied exactly. */
  facts?: readonly RecordFact[] | null;
  /** The verified primary action for this email, when the decider chose one. */
  action?: RecordAction | null;
  /** One sentence. */
  why: string;
  topics?: readonly TopicMatch[] | null;
  /** 0 to 1; none when the decider gives no number (the plain facts). */
  confidence?: number | null;
  sure: boolean;
  decidedBy: DecidedBy;
  /** The model's name; required for `decisions` and `thinking`, refused otherwise. */
  model?: string | null;
  /**
   * Write only while the stored record is still the plain facts' one from this email: a model's answer queued before
   * a newer email or a correction lands is dropped.
   */
  whileFactsFrom?: string;
}

/**
 * A correction fixes one conversation (RETHINK.md Part 3 item 32): its job, section and treatment at once, decided by
 * you, over whatever was there. It keeps the record's other fields, moves the record it replaces to history, and no
 * other decider replaces it.
 */
export interface CorrectionWrite {
  kind: 'correction';
  accountId: string;
  remoteThreadId: string;
  job: Job;
  section: string;
  treatment: Treatment;
}

/**
 * The inverse of a correction (DESIGN.md §5 rule 11): puts back, exactly, the decision the correction replaced, the
 * `thread_record_history` row it moved there. `null` when the conversation had no record: the plain facts decide it.
 */
export interface RecordRestoreWrite {
  kind: 'recordRestore';
  accountId: string;
  remoteThreadId: string;
  historyId: number | null;
  /** The thread's newest history row once the correction landed: a decision since makes the undo stale (`conflict`). */
  newest?: number | null;
}

export const CORRECTION_WHY = 'You moved it.';

const JOBS = new Set<string>(['ask', 'update', 'read', 'newPerson', 'record', 'other']);
const TREATMENTS = new Set<string>(['line', 'brief', 'full', 'hidden']);
const DECIDERS = new Set<string>(['you', 'facts', 'kind', 'decisions', 'thinking']);
const MODELS = new Set<string>(['decisions', 'thinking']);
const ACTION_KINDS = new Set<string>(['reply', 'nudge', 'done', 'link', 'attachment', 'calendar']);
const ACTION_LABEL_LIMIT = 60;
const ACTION_URL_LIMIT = 2_000;
const LABEL_BREAKS = /[\r\n\t\u0085\u2028\u2029]+/g;
const LABEL_CONTROL = /[\p{Cc}\p{Cf}]/gu;

/** Single-line, control-free action label within the contract's `line(60)` bound. */
export function cleanRecordActionLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(LABEL_BREAKS, ' ')
    .replace(LABEL_CONTROL, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned && cleaned.length <= ACTION_LABEL_LIMIT ? cleaned : undefined;
}

/** Strictly `https://` URLs with no userinfo, whitespace, or control chars, bounded post-encoding to 2,000 chars. */
export function safeRecordActionUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > ACTION_URL_LIMIT || /[\s\p{Cc}]/u.test(trimmed))
    return undefined;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.href.length > ACTION_URL_LIMIT
    )
      return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

/** Our default sections (RETHINK.md Part 1 item 3). */
export const JOB_SECTION: Readonly<Record<Job, string>> = {
  ask: 'needsYou',
  update: 'updates',
  read: 'newsletters',
  newPerson: 'newPeople',
  record: 'records',
  other: 'everythingElse',
};

export const PERSON_WHY = 'Plain facts: a person wrote it.';
const AUTOMATED_SENDER =
  /^((no|donot)repl(y|ies).*|mailerdaemon|postmaster|bounces?|notifications?)$/;
const BULK_PRECEDENCE = /^(bulk|list|junk)$/;
const BULK_CATEGORIES = [
  'category.promotions',
  'category.social',
  'category.updates',
  'category.forums',
];

/** From a person (Part 1 item 11), from the email's facts alone: no list headers, no automated address, no bulk tab. */
export function fromPerson({ message }: LaneInput) {
  const local = (message.from?.address.split('@')[0] ?? '').normalize('NFKC').toLowerCase();
  if (!local) return false;
  if (message.list.listId?.trim() || message.list.listUnsubscribe) return false;
  if (automatedHeaders(message.list)) return false;
  if (AUTOMATED_SENDER.test(local.split('+')[0].replace(/[^a-z0-9]/g, ''))) return false;
  return !message.roles.some(role => BULK_CATEGORIES.includes(role));
}

/** RFC 3834 Auto-Submitted other than `no`, or a bulk Precedence. */
function automatedHeaders({ precedence, autoSubmitted }: LaneInput['message']['list']) {
  const auto = autoSubmitted?.trim().toLowerCase();
  if (auto && auto !== 'no') return true;
  return BULK_PRECEDENCE.test(precedence?.trim().toLowerCase() ?? '');
}

/** Fixed sentences, so the plain-facts record carries no email text. */
const FACTS_WHY: Readonly<Record<Job, string>> = {
  ask: 'Plain facts: it asks you for something.',
  update: 'Plain facts: it tells you something that affects you.',
  read: 'Plain facts: it is something you chose to read.',
  newPerson: 'Plain facts: someone new is writing to you.',
  record: 'Plain facts: it is a record to keep.',
  other: 'Plain facts: it wants something you never asked for.',
};

const DECISION_COLS = [
  'job',
  'kind',
  'section',
  'treatment',
  'short',
  'facts_json',
  'action_json',
  'why',
  'topics_json',
  'confidence',
  'sure',
  'decided_by',
  'model',
] as const;
const COLS = ['decided_from', 'seen_upto', ...DECISION_COLS, 'decided_at'] as const;

type Row = Record<(typeof COLS)[number], string | number | null>;
interface StoredRow extends Row {
  [k: string]: string | number | null;
}

function invalid(message: string): never {
  throw new StoreError('invalid', message);
}

function checkAction(action: RecordAction | null | undefined) {
  if (action === undefined || action === null) return;
  if (!ACTION_KINDS.has(action.kind)) invalid(`Unknown action kind ${String(action.kind)}`);
  const rawLabel = typeof action.label === 'string' ? action.label : '';
  const trimmed = rawLabel.trim();
  if (!trimmed || trimmed.length > ACTION_LABEL_LIMIT || /[\r\n\p{Cc}\p{Cf}]/u.test(rawLabel))
    invalid('A record action needs a single-line short label');
  if (action.kind === 'link') {
    if (!safeRecordActionUrl(action.url)) invalid('A link action needs a valid https URL');
  } else if (action.url !== undefined) {
    invalid('Only a link action may carry a URL');
  }
}

function check(w: RecordWrite) {
  if (!w.accountId || !w.remoteThreadId || !w.decidedFrom)
    invalid('A record needs an account, a thread and the email it was decided from');
  if (!JOBS.has(w.job)) invalid(`Unknown job ${String(w.job)}`);
  if (!TREATMENTS.has(w.treatment)) invalid(`Unknown treatment ${String(w.treatment)}`);
  if (!DECIDERS.has(w.decidedBy)) invalid(`Unknown decider ${String(w.decidedBy)}`);
  if (typeof w.section !== 'string' || !w.section) invalid('A record needs a section');
  if (typeof w.why !== 'string' || !w.why) invalid('A record needs a why');
  if (MODELS.has(w.decidedBy) !== Boolean(w.model))
    invalid('A model decision names its model, and only a model decision does');
  const c = w.confidence;
  if (c !== undefined && c !== null && !(c >= 0 && c <= 1)) invalid('Confidence is 0 to 1');
  checkAction(w.action);
}

const json = (value: unknown) =>
  value === undefined || value === null ? null : JSON.stringify(value);

function rowOf(w: RecordWrite, stored: StoredRow | undefined, now: number): Row {
  return {
    decided_from: w.decidedFrom,
    seen_upto: w.seenUpTo === undefined ? (stored?.seen_upto ?? null) : w.seenUpTo,
    job: w.job,
    kind: w.mailKind ?? null,
    section: w.section,
    treatment: w.treatment,
    short: w.short ?? null,
    facts_json: json(w.facts),
    action_json: json(w.action),
    why: w.why,
    topics_json: json(w.topics),
    confidence: w.confidence ?? null,
    sure: w.sure ? 1 : 0,
    decided_by: w.decidedBy,
    model: w.model ?? null,
    decided_at: now,
  };
}

function keepHistory(tx: CommitExtensionTx, threadId: number) {
  tx.run(
    `INSERT INTO thread_record_history(thread_id, account_id, ${COLS.join(', ')}, replaced_at)
    SELECT thread_id, account_id, ${COLS.join(', ')}, ? FROM thread_record WHERE thread_id = ?`,
    tx.now(),
    threadId,
  );
}

const factsFrom = (stored: StoredRow | undefined, decidedFrom: string) =>
  stored?.decided_by === 'facts' && stored.decided_from === decidedFrom;

const sameDecision = (a: Row, b: Row) => DECISION_COLS.every(col => a[col] === b[col]);

function threadOf(tx: CommitExtensionTx, accountId: string, remoteThreadId: string) {
  const threadId = tx.threadRowId(accountId, remoteThreadId);
  if (threadId === undefined && tx.origin === 'local')
    throw new StoreError('notFound', `Thread ${remoteThreadId} is not in the store`);
  return threadId;
}

const storedRow = (tx: CommitExtensionTx, threadId: number) =>
  tx.get<StoredRow>(`SELECT ${COLS.join(', ')} FROM thread_record WHERE thread_id = ?`, threadId);

interface Target {
  accountId: string;
  remoteThreadId: string;
  threadId: number;
}

/** Whether a stored record currently qualifies for Home (matches `HOME_MEMBER` in `record-api.ts`). */
function recordInHome(tx: CommitExtensionTx, accountId: string, remoteThreadId: string) {
  return tx.get<{ thread_id: number; in_home: number }>(
    `SELECT r.thread_id,
      (w.status = 'new'
        AND coalesce(w.hidden_from_home, 0) = 0
        AND ((r.section = 'waitingOn' AND w.reply_status = 'awaitingReply')
          OR EXISTS (SELECT 1 FROM thread_folders hf JOIN folders hfl ON hfl.id = hf.folder_id
            WHERE hf.thread_id = r.thread_id AND hfl.role = 'inbox')
          OR (t.last_inbound_date IS NOT NULL
            AND (w.edited_at IS NOT NULL
              OR NOT EXISTS (SELECT 1 FROM folders af WHERE af.account_id = r.account_id AND af.role = 'inbox'))))
        AND ${visible('r.thread_id')}) AS in_home
    FROM thread_record r
    JOIN threads t ON t.id = r.thread_id
    LEFT JOIN thread_workflow w ON w.thread_id = r.thread_id
    WHERE t.account_id = ? AND t.remote_id = ?`,
    accountId,
    remoteThreadId,
  );
}

/** The thread's rollups and a `Record` change: by conversation id, or one per account in a coarse commit (or when off Home). */
function touched(tx: CommitExtensionTx, accountId: string, remoteThreadId: string, op: 'u' | 'd') {
  tx.touchThread(accountId, remoteThreadId);
  if (tx.coarse) {
    tx.mark('Record', accountId, '*');
    return;
  }
  tx.mark('Record', `${accountId}:${remoteThreadId}`, op);
  if (op === 'u') {
    const row = recordInHome(tx, accountId, remoteThreadId);
    if (row && row.in_home !== 1) tx.mark('Record', accountId, '*');
  }
}

/** Writes `next` as the current record: a different decision moves the stored one to history first. */
function put(tx: CommitExtensionTx, t: Target, stored: StoredRow | undefined, next: Row) {
  const same = stored !== undefined && sameDecision(stored, next);
  if (same && stored.decided_from === next.decided_from && stored.seen_upto === next.seen_upto)
    return;
  if (stored && !same) keepHistory(tx, t.threadId);
  tx.run(
    `INSERT INTO thread_record(thread_id, account_id, last_date, ${COLS.join(', ')})
    VALUES(?1, ?2, (SELECT last_date FROM threads WHERE id = ?1), ${COLS.map(() => '?').join(', ')})
    ON CONFLICT(thread_id) DO UPDATE SET last_date = excluded.last_date,
    ${COLS.map(col => `${col} = excluded.${col}`).join(', ')}`,
    t.threadId,
    t.accountId,
    ...COLS.map(col => next[col]),
  );
  touched(tx, t.accountId, t.remoteThreadId, 'u');
}

function applyRecord(w: RecordWrite, tx: CommitExtensionTx) {
  check(w);
  const threadId = threadOf(tx, w.accountId, w.remoteThreadId);
  if (threadId === undefined) return;
  const stored = storedRow(tx, threadId);
  if (stored?.decided_by === 'you' && w.decidedBy !== 'you') return;
  if (w.whileFactsFrom !== undefined && !factsFrom(stored, w.whileFactsFrom)) return;
  put(tx, { ...w, threadId }, stored, rowOf(w, stored, tx.now()));
}

function checkCorrection(w: CorrectionWrite) {
  if (!w.accountId || !w.remoteThreadId) invalid('A correction needs an account and a thread');
  if (!JOBS.has(w.job)) invalid(`Unknown job ${String(w.job)}`);
  if (!TREATMENTS.has(w.treatment)) invalid(`Unknown treatment ${String(w.treatment)}`);
  if (typeof w.section !== 'string' || !w.section) invalid('A correction needs a section');
}

function applyCorrection(w: CorrectionWrite, tx: CommitExtensionTx) {
  checkCorrection(w);
  const threadId = threadOf(tx, w.accountId, w.remoteThreadId);
  if (threadId === undefined) return;
  const stored = storedRow(tx, threadId);
  const decidedFrom =
    stored?.decided_from ?? tx.laneInput(w.accountId, w.remoteThreadId)?.messageRemoteId;
  if (typeof decidedFrom !== 'string')
    throw new StoreError('notFound', `Thread ${w.remoteThreadId} has no email to correct`);
  const next: Row = {
    decided_from: decidedFrom,
    seen_upto: stored?.seen_upto ?? null,
    job: w.job,
    kind: stored?.kind ?? null,
    section: w.section,
    treatment: w.treatment,
    short: stored?.short ?? null,
    facts_json: stored?.facts_json ?? null,
    action_json: stored?.action_json ?? null,
    why: CORRECTION_WHY,
    topics_json: stored?.topics_json ?? null,
    confidence: null,
    sure: 1,
    decided_by: 'you',
    model: null,
    decided_at: tx.now(),
  };
  put(tx, { ...w, threadId }, stored, next);
}

function applyRestore(w: RecordRestoreWrite, tx: CommitExtensionTx) {
  if (!w.accountId || !w.remoteThreadId) invalid('A restore needs an account and a thread');
  const threadId = threadOf(tx, w.accountId, w.remoteThreadId);
  if (threadId === undefined) return;
  if (w.newest !== undefined && newestHistory(tx, threadId) !== w.newest)
    throw new StoreError('conflict', 'The record changed after that correction');
  const stored = storedRow(tx, threadId);
  if (w.historyId === null) return unrecord(tx, { ...w, threadId }, stored);
  const before = tx.get<StoredRow>(
    `SELECT ${COLS.join(', ')} FROM thread_record_history WHERE id = ? AND thread_id = ?`,
    w.historyId,
    threadId,
  );
  if (!before)
    throw new StoreError('notFound', `Record history ${w.historyId} is not in the store`);
  put(tx, { ...w, threadId }, stored, before);
}

export function newestHistory(q: Pick<CommitExtensionTx, 'get'>, threadId: number): number | null {
  const row = q.get<{ id: number | null }>(
    'SELECT MAX(id) AS id FROM thread_record_history WHERE thread_id = ?',
    threadId,
  );
  return row?.id ?? null;
}

/** Undo of a first record: the correction moves to history and the plain facts decide again. */
function unrecord(tx: CommitExtensionTx, t: Target, stored: StoredRow | undefined) {
  if (stored) {
    keepHistory(tx, t.threadId);
    tx.run('DELETE FROM thread_record WHERE thread_id = ?', t.threadId);
    touched(tx, t.accountId, t.remoteThreadId, 'd');
  }
  fill(tx, t.accountId, t.remoteThreadId);
}

function apply(write: { kind: string }, tx: CommitExtensionTx) {
  if (write.kind === 'correction') return applyCorrection(write as CorrectionWrite, tx);
  if (write.kind === 'recordRestore') return applyRestore(write as RecordRestoreWrite, tx);
  return applyRecord(write as RecordWrite, tx);
}

/** A `jobFor` bug must not stop mail arriving: a throw or an unknown job leaves the record as it was. */
function safeJob(input: LaneInput) {
  try {
    const result = jobFor(input);
    return JOBS.has(result?.job) ? result : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The no-model record (Part 1 items 9 and 11): the job and its sure or unsure are `jobFor`'s. Mail from a person goes
 * to Needs you; other mail goes to its job's section. The email is shown in full, because nothing can be shortened
 * without a model. Only a sure record or "never asked for" that no person wrote is hidden.
 */
export function factsRecord(
  accountId: string,
  remoteThreadId: string,
  decidedFrom: string,
  input: LaneInput,
): RecordWrite | undefined {
  if (input.message.flags.fromMe) {
    return {
      kind: 'record',
      accountId,
      remoteThreadId,
      decidedFrom,
      job: 'update',
      section: 'updates',
      treatment: 'full',
      why: 'Plain facts: a note you sent to your inbox.',
      sure: false,
      decidedBy: 'facts',
    };
  }
  const result = safeJob(input);
  if (!result) return undefined;
  const sure = result.confidence === 'sure';
  const person = fromPerson(input);
  const hidden = !person && sure && (result.job === 'record' || result.job === 'other');
  return {
    kind: 'record',
    accountId,
    remoteThreadId,
    decidedFrom,
    job: result.job,
    section: person ? 'needsYou' : JOB_SECTION[result.job],
    treatment: hidden ? 'hidden' : 'full',
    why: person ? PERSON_WHY : FACTS_WHY[result.job],
    sure,
    decidedBy: 'facts',
  };
}

/** Corrections always win; a model's or inherited kind decision stands until a newer email arrives; the plain facts replace their own. */
function factsMayReplace(current: Current | undefined, decidedFrom: string) {
  if (!current || current.decided_by === 'facts') return true;
  if (current.decided_by === 'you') return false;
  return current.decided_from !== decidedFrom;
}

interface Current {
  thread_id: number;
  decided_by: string;
  decided_from: string;
  [k: string]: string | number;
}

function currentRecord(tx: CommitExtensionTx, accountId: string, remoteThreadId: string) {
  return tx.get<Current>(
    `SELECT r.thread_id, r.decided_by, r.decided_from FROM thread_record r JOIN threads t ON t.id = r.thread_id
    WHERE t.account_id = ? AND t.remote_id = ?`,
    accountId,
    remoteThreadId,
  );
}

/** No inbound email is left (deleted, in Trash or Spam): the record moves to history, unless it is a correction. */
function retire(tx: CommitExtensionTx, accountId: string, remoteThreadId: string) {
  const current = currentRecord(tx, accountId, remoteThreadId);
  if (!current || current.decided_by === 'you') return;
  keepHistory(tx, current.thread_id);
  tx.run('DELETE FROM thread_record WHERE thread_id = ?', current.thread_id);
  touched(tx, accountId, remoteThreadId, 'd');
}

function fill(tx: CommitExtensionTx, accountId: string, remoteThreadId: string) {
  const decision = tx.laneInput(accountId, remoteThreadId);
  if (!decision) return retire(tx, accountId, remoteThreadId);
  const current = currentRecord(tx, accountId, remoteThreadId);
  if (!factsMayReplace(current, decision.messageRemoteId)) return;
  const write = factsRecord(accountId, remoteThreadId, decision.messageRemoteId, decision.input);
  if (write) applyRecord(placedFacts(write, tx), tx);
}

/** Places a plain-facts record by the blocks' fixed fields (Part 3 item 12) inside the commit that writes it. */
export type FactsPlacement = (write: RecordWrite, tx: CommitExtensionTx) => RecordWrite;

let placement: FactsPlacement | undefined;

/** Set by the record's lane once the blocks load; the answer takes it away again if it is still the one set. */
export function useFactsPlacement(next: FactsPlacement) {
  placement = next;
  return () => {
    if (placement === next) placement = undefined;
  };
}

/** Before the blocks load, or if placing fails, the plain facts' own section and treatment stand. */
function placedFacts(write: RecordWrite, tx: CommitExtensionTx) {
  try {
    return placement ? placement(write, tx) : write;
  } catch {
    return write;
  }
}

/** Threads given a record per sync commit while mail stored before the record existed is caught up. */
export const RECORD_BACKFILL_BATCH = 100;
const BACKFILL_KEY = 'record_backfill';

/**
 * The next threads with no record, walked from the newest thread id down; `meta.record_backfill` keeps the place
 * (`r:<id>`, then `done`). Only a sync commit carries a batch (`catchUp`), so the owner's own actions stay quick, and
 * once the walk ends later commits pay one lookup.
 */
function unrecordedThreads(tx: CommitExtensionTx) {
  const mark = tx.get<{ value: string }>(
    'SELECT value FROM meta WHERE key = ?',
    BACKFILL_KEY,
  )?.value;
  if (mark === 'done') return [];
  const from = mark && /^r:\d+$/.test(mark) ? Number(mark.slice(2)) : Number.MAX_SAFE_INTEGER;
  const rows = tx.all<{ id: number; account_id: string; remote_id: string }>(
    `SELECT t.id, t.account_id, t.remote_id FROM threads t
    WHERE t.id < ? AND NOT EXISTS (SELECT 1 FROM thread_record r WHERE r.thread_id = t.id)
    ORDER BY t.id DESC LIMIT ?`,
    from,
    RECORD_BACKFILL_BATCH,
  );
  const last = rows[rows.length - 1];
  const next = rows.length === RECORD_BACKFILL_BATCH && last ? `r:${last.id}` : 'done';
  tx.run(
    'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    BACKFILL_KEY,
    next,
  );
  return rows.map(r => [r.account_id, r.remote_id] as const);
}

/**
 * Every conversation whose emails changed in this commit (new or deleted mail, a label, Gmail tab, Trash or flag change)
 * is decided again from its newest inbound email.
 */
function recordThreads(threads: readonly ChangedThread[], tx: CommitExtensionTx) {
  for (const t of threads) {
    fill(tx, t.accountId, t.remoteThreadId);
    followDate(tx, t.accountId, t.remoteThreadId);
    shown(tx, t.accountId, t.remoteThreadId);
  }
}

/**
 * Home and panels show a record's headers (read, star, labels, subject, date, count) from the thread, so a header-only
 * change names the conversation in `Record/changed` even when the decision held. When the thread is no longer on Home
 * (Done, Later, hidden, Trash or Spam — e.g. marking an unread thread Done or trashing it), also emit a coarse account
 * mark so `HomeFeed` re-reads `Record/home` instead of trusting `Record/get`.
 */
function shown(tx: CommitExtensionTx, accountId: string, remoteThreadId: string) {
  const row = recordInHome(tx, accountId, remoteThreadId);
  if (!row) return;
  if (tx.coarse) {
    tx.mark('Record', accountId, '*');
    return;
  }
  tx.mark('Record', `${accountId}:${remoteThreadId}`, 'u');
  if (row.in_home !== 1) tx.mark('Record', accountId, '*');
}

/** Home's sort key (`thread_record.last_date`, 0009) follows the thread's newest email, even when the decision holds. */
function followDate(tx: CommitExtensionTx, accountId: string, remoteThreadId: string) {
  const row = tx.get<{ thread_id: number; last_date: number }>(
    `SELECT r.thread_id, t.last_date FROM thread_record r JOIN threads t ON t.id = r.thread_id
    WHERE t.account_id = ? AND t.remote_id = ? AND r.last_date != t.last_date`,
    accountId,
    remoteThreadId,
  );
  if (!row) return;
  tx.run(
    'UPDATE thread_record SET last_date = ? WHERE thread_id = ?',
    row.last_date,
    row.thread_id,
  );
  touched(tx, accountId, remoteThreadId, 'u');
}

/** Each sync commit gives a batch of conversations stored before the record existed their first one. */
function recordCatchUp(tx: CommitExtensionTx) {
  for (const [accountId, remoteThreadId] of unrecordedThreads(tx))
    fill(tx, accountId, remoteThreadId);
}

/** Seam 2: the record's only writer. */
export const recordExtension: CommitExtension = {
  lane: 'eng-ai',
  kinds: ['record', 'correction', 'recordRestore'],
  changeTypes: ['Record'],
  apply,
  threads: recordThreads,
  catchUp: recordCatchUp,
};
