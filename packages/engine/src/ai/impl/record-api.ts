import type { Input, Output, Receipt } from '@aplos/contract';
import { ContractError } from '@aplos/contract/contract-error';
import type { PanelInvite, PanelRecord, PanelRecordAction } from '@aplos/contract/panels/protocol';
import { loadedBlocks } from '../../blocks/live/compiled';
import { compileBlocks } from '../../blocks/resolve';
import { runCall } from '../../calendar/holds-call';
import type { HeldCall } from '../../calendar/holds-types';
import {
  resolveThreadInvite,
  resolveThreadInvites,
  toCalendarRsvp,
  type LinkedInvite,
} from '../../calendar/invite';
import { auditWrites } from '../../host/audit';
import { nonce, type MethodContext } from '../../methods/types';
import { StoreError, type StorePort, type StoreReader } from '../../store/port';
import { splitId, visible } from '../../views/compile';
import {
  cleanRecordActionLabel,
  newestHistory,
  safeRecordActionUrl,
  type DecidedBy,
  type RecordWrite,
  type Treatment,
} from '../record';
import { correct, type BlockOffer } from './correct';

/*
 * The record through the contract (lazy-loaded): `Record/get` for the reader, `Record/home` for Home's feed, and
 * `Record/correct` / `Record/undo` over `correct.ts`. Panels see the record's fields, never the email's text.
 */

/** The shipped `home` file's order (`blocks/defaults/home.json`), for an engine the host gave no block folder. */
export const DEFAULT_HOME_ORDER: readonly string[] = [
  'needsYou',
  'updates',
  'newPeople',
  'waitingOn',
];

const PAGE = 200;
/** The section Home orders by due date (DESIGN §7.2: the soonest due first, undated last), then newest. */
const DUE_SECTION = 'needsYou';
/** Sorts after every `YYYY-MM-DD`, so undated conversations come last. */
const UNDATED = '~';

/** A due date and who set it (DESIGN §7.2: you, structured data, or a date the AI found). */
export interface RecordDue {
  date: string;
  source: 'user' | 'structured' | 'ai';
}

/** The panel record plus Home's due date and the Later date it came back from. */
export type HomeRecord = PanelRecord & { due?: RecordDue; back?: number };
const NOT_FOUND = 'That conversation has no record yet.';

interface Row {
  [k: string]: string | number | null;
  thread_id: number;
  account_id: string;
  remote_id: string;
  decided_from: string;
  seen_upto: string | null;
  job: RecordWrite['job'];
  kind: string | null;
  section: string;
  treatment: Treatment;
  short: string | null;
  facts_json: string | null;
  action_json: string | null;
  why: string;
  topics_json: string | null;
  confidence: number | null;
  sure: number;
  decided_by: DecidedBy;
  model: string | null;
  decided_at: number;
  subject: string | null;
  last_date: number;
  unread_count: number;
  msg_count: number;
  from_name: string | null;
  from_addr: string | null;
  due_date: string | null;
  due_source: RecordDue['source'] | null;
  status: string | null;
  later_until: number | null;
  hidden_from_home: number | null;
  sort_date: number;
}

const COLUMNS = `SELECT r.thread_id, t.account_id, t.remote_id, r.decided_from, r.seen_upto, r.job, r.kind, r.section,
  r.treatment, r.short, r.facts_json, r.action_json, r.why, r.topics_json, r.confidence, r.sure, r.decided_by, r.model, r.decided_at,
  t.subject, t.last_date, t.unread_count, t.msg_count, m.from_name, m.from_addr,
  w.due_date, w.due_source, w.status, w.later_until, w.hidden_from_home`;

const SELECT = `${COLUMNS}, r.last_date AS sort_date
FROM thread_record r JOIN threads t ON t.id = r.thread_id
LEFT JOIN thread_workflow w ON w.thread_id = r.thread_id
LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from`;

/** Authoritative Home membership (views/sections.ts): active account, not hidden, visible, and new or due from Later. */
const HOME_JOIN = `JOIN thread_workflow w ON w.thread_id = r.thread_id
JOIN accounts a ON a.id = t.account_id`;

const HOME_MEMBER = `a.status <> 'removing'
  AND coalesce(w.hidden_from_home, 0) = 0
  AND ((w.status = 'new' AND ((r.section = 'waitingOn' AND w.reply_status = 'awaitingReply')
      OR EXISTS (SELECT 1 FROM thread_folders hf JOIN folders hfl ON hfl.id = hf.folder_id
        WHERE hf.thread_id = r.thread_id AND hfl.role = 'inbox')
      OR (t.last_inbound_date IS NOT NULL
        AND (w.edited_at IS NOT NULL
          OR NOT EXISTS (SELECT 1 FROM folders af WHERE af.account_id = r.account_id AND af.role = 'inbox')))))
    OR (w.status = 'later' AND w.later_until <= ?))
  AND ${visible('r.thread_id')}`;

/** Every visible conversation with a record, including filed, Done and Later mail (excludes Trash, Spam and removing accounts). */
const ALL_MEMBER = `a.status <> 'removing'
  AND ${visible('r.thread_id')}`;

/**
 * Drives from `thread_workflow_due_home` via `CROSS JOIN` so SQLite cannot flip to `thread_record_home` and sort
 * the whole section in a temporary B-tree.
 */
const DATED_SELECT = `${COLUMNS}, w.last_date AS sort_date
FROM thread_workflow w INDEXED BY thread_workflow_due_home
CROSS JOIN thread_record r ON r.thread_id = w.thread_id
JOIN threads t ON t.id = r.thread_id
JOIN accounts a ON a.id = t.account_id
LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from`;

/** Drives from `thread_record_home` via `CROSS JOIN` so small `accounts` cannot trigger a temp B-tree after ANALYZE. */
const HOME_SELECT = `${COLUMNS}, r.last_date AS sort_date
FROM thread_record r INDEXED BY thread_record_home
CROSS JOIN threads t ON t.id = r.thread_id
${HOME_JOIN}
LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from`;

/** Drives from `thread_record_home` via `CROSS JOIN` for `scope: 'all'` views (Newsletters, Receipts and records, Everything else). */
const ALL_SELECT = `${COLUMNS}, r.last_date AS sort_date
FROM thread_record r INDEXED BY thread_record_home
CROSS JOIN threads t ON t.id = r.thread_id
LEFT JOIN thread_workflow w ON w.thread_id = r.thread_id
JOIN accounts a ON a.id = t.account_id
LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from`;

const DATED_WHERE = `WHERE r.section = ? AND w.due_date IS NOT NULL AND ${HOME_MEMBER}`;
const DATED_ORDER = 'ORDER BY w.due_date, w.last_date DESC, w.thread_id DESC LIMIT ?';
const HOME_ORDER = 'ORDER BY r.last_date DESC, r.thread_id DESC LIMIT ?';

/** The exact SQL `Record/home` runs for each page shape, exported so tests assert their query plans. */
export const HOME_QUERIES = {
  datedFirst: `${DATED_SELECT} ${DATED_WHERE} ${DATED_ORDER}`,
  datedNext: `${DATED_SELECT} ${DATED_WHERE} AND w.due_date >= ? AND (w.due_date > ? OR (w.due_date = ? AND (w.last_date, w.thread_id) < (?, ?))) ${DATED_ORDER}`,
  undatedFirst: `${HOME_SELECT} WHERE r.section = ? AND w.due_date IS NULL AND ${HOME_MEMBER} ${HOME_ORDER}`,
  undatedNext: `${HOME_SELECT} WHERE r.section = ? AND w.due_date IS NULL AND ${HOME_MEMBER} AND (r.last_date, r.thread_id) < (?, ?) ${HOME_ORDER}`,
  sectionFirst: `${HOME_SELECT} WHERE r.section = ? AND ${HOME_MEMBER} ${HOME_ORDER}`,
  sectionNext: `${HOME_SELECT} WHERE r.section = ? AND ${HOME_MEMBER} AND (r.last_date, r.thread_id) < (?, ?) ${HOME_ORDER}`,
  allFirst: `${ALL_SELECT} WHERE r.section = ? AND ${ALL_MEMBER} ${HOME_ORDER}`,
  allNext: `${ALL_SELECT} WHERE r.section = ? AND ${ALL_MEMBER} AND (r.last_date, r.thread_id) < (?, ?) ${HOME_ORDER}`,
} as const;

const parsed = <T>(json: string | null): T | undefined =>
  json ? (JSON.parse(json) as T) : undefined;
const clip = (s: string | null | undefined, max: number) => (s ? s.slice(0, max) : undefined);

const ACTION_KINDS = new Set(['reply', 'nudge', 'done', 'link', 'attachment', 'calendar']);

function actionOf(raw: string | null): PanelRecordAction | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<PanelRecordAction> | null;
    if (!value || typeof value !== 'object') return undefined;
    if (typeof value.kind !== 'string' || !ACTION_KINDS.has(value.kind)) return undefined;
    const label = cleanRecordActionLabel(value.label);
    if (!label) return undefined;
    if (value.kind === 'link') {
      const url = safeRecordActionUrl(value.url);
      return url ? { kind: 'link', label, url } : undefined;
    }
    return { kind: value.kind as PanelRecordAction['kind'], label };
  } catch {
    return undefined;
  }
}

function fromOf(r: Row): PanelRecord['headers']['from'] {
  const from: PanelRecord['headers']['from'] = {};
  const name = clip(r.from_name, 200);
  const address = clip(r.from_addr, 320);
  if (name) from.name = name;
  if (address) from.address = address;
  return from;
}

/** Drops absent fields, so the record parses as the contract's optional fields. */
function defined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

function dueOf(r: Row): RecordDue | undefined {
  if (!r.due_date || !r.due_source) return undefined;
  return { date: r.due_date.slice(0, 10), source: r.due_source };
}

/** Back from Later: the Later date that has come, unless you cleared it from Home (as `views/rows.ts` `isFromLater`). */
function backOf(r: Row, now: number): number | undefined {
  const back =
    r.status === 'later' &&
    r.later_until !== null &&
    r.later_until <= now &&
    r.hidden_from_home !== 1;
  return back ? r.later_until! : undefined;
}

export function panelRecord(r: Row, now: number, invite?: PanelInvite): HomeRecord {
  return defined({
    conversationId: `${r.account_id}:${r.remote_id}`,
    accountId: r.account_id,
    decidedFrom: r.decided_from,
    seenUpTo: r.seen_upto ?? undefined,
    job: r.job,
    kind: clip(r.kind, 100),
    section: r.section,
    treatment: r.treatment,
    short: clip(r.short, 2_000),
    facts: parsed<RecordWrite['facts']>(r.facts_json) as PanelRecord['facts'],
    action: actionOf(r.action_json),
    why: r.why.slice(0, 500),
    topics: parsed<RecordWrite['topics']>(r.topics_json) as PanelRecord['topics'],
    confidence: r.confidence ?? undefined,
    sure: r.sure === 1,
    decidedBy: r.decided_by,
    model: clip(r.model, 200),
    decidedAt: r.decided_at,
    invite,
    headers: {
      from: fromOf(r),
      subject: (r.subject ?? '').slice(0, 2_000),
      date: r.last_date,
      unread: r.unread_count > 0,
      messageCount: r.msg_count,
    },
    due: dueOf(r),
    back: backOf(r, now),
  });
}

export function target(q: StoreReader, conversationId: string) {
  const parts = splitId(q, conversationId);
  if (!parts)
    throw new ContractError({ type: 'notFound', message: 'That conversation is not in Aplos.' });
  return parts;
}

function threadRow(q: StoreReader, accountId: string, remoteId: string): number {
  const row = q.get<{ id: number }>(
    'SELECT id FROM threads WHERE account_id = ? AND remote_id = ?',
    accountId,
    remoteId,
  );
  if (!row)
    throw new ContractError({ type: 'notFound', message: 'That conversation is not in Aplos.' });
  return row.id;
}

function readOne(q: StoreReader, conversationId: string) {
  const { accountId, remoteId } = target(q, conversationId);
  return q.get<Row>(`${SELECT} WHERE t.account_id = ? AND t.remote_id = ?`, accountId, remoteId);
}

export async function recordGet(
  args: Input<'Record/get'>,
  ctx: MethodContext,
): Promise<Output<'Record/get'>> {
  const row = ctx.services.store.read(q => readOne(q, args.conversationId));
  if (!row) throw new ContractError({ type: 'notFound', message: NOT_FOUND });
  const linked = await resolveThreadInvite(ctx.services, row.account_id, row.thread_id);
  return { record: panelRecord(row, ctx.services.clock.now(), linked?.panel) };
}

type RecordScope = 'home' | 'all';

/** Home's sections: the `home` order, then any other section a record sits in, by name (as `compileBlocks` orders them). */
export function homeOrder(
  q: StoreReader,
  listed: readonly string[],
  now = Date.now(),
  scope: RecordScope = 'home',
  accountId?: string,
): string[] {
  const order = [...new Set(listed)];
  const known = new Set(order);
  for (const section of usedSections(q, now, scope, accountId)) {
    if (!known.has(section)) order.push(section);
  }
  return order;
}

/** Every section a record sits in, by name: one index step per section (`thread_record_home`), not a scan of records. */
function usedSections(
  q: StoreReader,
  now: number,
  scope: RecordScope,
  accountId?: string,
): string[] {
  const acct = accountId === undefined ? '' : ' AND r.account_id = ?';
  const acctParams = accountId === undefined ? [] : [accountId];
  const next = (after: string) =>
    scope === 'all'
      ? q.get<{ section: string }>(
          `SELECT r.section FROM thread_record r JOIN threads t ON t.id = r.thread_id
          JOIN accounts a ON a.id = t.account_id
          WHERE r.section > ?${acct} AND ${ALL_MEMBER} ORDER BY r.section LIMIT 1`,
          after,
          ...acctParams,
        )?.section
      : q.get<{ section: string }>(
          `SELECT r.section FROM thread_record r JOIN threads t ON t.id = r.thread_id ${HOME_JOIN}
          WHERE r.section > ?${acct} AND ${HOME_MEMBER} ORDER BY r.section LIMIT 1`,
          after,
          ...acctParams,
          now,
        )?.section;
  const sections: string[] = [];
  for (let s = next(''); s !== undefined; s = next(s)) sections.push(s);
  return sections;
}

interface Cursor {
  section: string;
  date: number;
  threadId: number;
  /** The due key (`YYYY-MM-DD`, or `~` undated), read only in `DUE_SECTION`. */
  due: string;
}

/** `section|date|threadId|due`: a section name (`SectionName`) and a due date never hold a `|`. */
const cursorText = (c: Cursor) => `${c.section}|${c.date}|${c.threadId}|${c.due}`;

function cursorOf(text: string | undefined): Cursor | undefined {
  if (text === undefined) return undefined;
  const parts = text.split('|');
  const [section, date, threadId, due = UNDATED] = parts;
  const valid =
    (parts.length === 3 || parts.length === 4) &&
    Boolean(section) &&
    date !== undefined &&
    /^-?\d+$/.test(date) &&
    threadId !== undefined &&
    /^\d+$/.test(threadId) &&
    due.length > 0 &&
    Number.isSafeInteger(Number(date)) &&
    Number.isSafeInteger(Number(threadId));
  if (!valid)
    throw new ContractError({ type: 'invalid', message: 'That page of Home is not valid.' });
  return { section: section!, date: Number(date), threadId: Number(threadId), due };
}

function withAccount(sql: string, orderClause: string, accountId?: string): string {
  if (accountId === undefined) return sql;
  return sql.replace(orderClause, `AND r.account_id = ? ${orderClause}`);
}

/**
 * One section's records newest first, after the cursor when it points into this section, read in `thread_record_home`
 * order (`r.last_date` is the thread's `last_date`, kept equal by the record's `threads` hook).
 */
function sectionPage(
  q: StoreReader,
  section: string,
  after: Cursor | undefined,
  limit: number,
  now: number,
  scope: RecordScope,
  accountId?: string,
) {
  const acctParams = accountId === undefined ? [] : [accountId];
  if (scope === 'all') {
    if (!after) {
      return q.all<Row>(
        withAccount(HOME_QUERIES.allFirst, HOME_ORDER, accountId),
        section,
        ...acctParams,
        limit,
      );
    }
    return q.all<Row>(
      withAccount(HOME_QUERIES.allNext, HOME_ORDER, accountId),
      section,
      after.date,
      after.threadId,
      ...acctParams,
      limit,
    );
  }
  if (section === DUE_SECTION) return duePage(q, after, limit, now, accountId);
  if (!after) {
    return q.all<Row>(
      withAccount(HOME_QUERIES.sectionFirst, HOME_ORDER, accountId),
      section,
      now,
      ...acctParams,
      limit,
    );
  }
  return q.all<Row>(
    withAccount(HOME_QUERIES.sectionNext, HOME_ORDER, accountId),
    section,
    now,
    after.date,
    after.threadId,
    ...acctParams,
    limit,
  );
}

/** Needs you's dated conversations in `thread_workflow_due_home` order, after the cursor when it is dated. */
function datedPage(
  q: StoreReader,
  after: Cursor | undefined,
  limit: number,
  now: number,
  accountId?: string,
) {
  const acctParams = accountId === undefined ? [] : [accountId];
  if (!after) {
    return q.all<Row>(
      withAccount(HOME_QUERIES.datedFirst, DATED_ORDER, accountId),
      DUE_SECTION,
      now,
      ...acctParams,
      limit,
    );
  }
  return q.all<Row>(
    withAccount(HOME_QUERIES.datedNext, DATED_ORDER, accountId),
    DUE_SECTION,
    now,
    after.due,
    after.due,
    after.due,
    after.date,
    after.threadId,
    ...acctParams,
    limit,
  );
}

/** Needs you's undated conversations in `thread_record_home` order: Home's newest-first order, after the cursor. */
function undatedPage(
  q: StoreReader,
  after: Cursor | undefined,
  limit: number,
  now: number,
  accountId?: string,
) {
  const acctParams = accountId === undefined ? [] : [accountId];
  if (!after) {
    return q.all<Row>(
      withAccount(HOME_QUERIES.undatedFirst, HOME_ORDER, accountId),
      DUE_SECTION,
      now,
      ...acctParams,
      limit,
    );
  }
  return q.all<Row>(
    withAccount(HOME_QUERIES.undatedNext, HOME_ORDER, accountId),
    DUE_SECTION,
    now,
    after.date,
    after.threadId,
    ...acctParams,
    limit,
  );
}

/** Needs you: every dated conversation before the undated rest, so one page is the dated index then Home order. */
function duePage(
  q: StoreReader,
  after: Cursor | undefined,
  limit: number,
  now: number,
  accountId?: string,
) {
  const rows: Row[] = [];
  if (!after || after.due !== UNDATED) rows.push(...datedPage(q, after, limit, now, accountId));
  if (rows.length < limit) {
    const undatedAfter = after?.due === UNDATED ? after : undefined;
    rows.push(...undatedPage(q, undatedAfter, limit - rows.length, now, accountId));
  }
  return rows;
}

function feedPage(
  q: StoreReader,
  order: readonly string[],
  after: Cursor | undefined,
  limit: number,
  now: number,
  scope: RecordScope,
  accountId?: string,
) {
  const start = after ? Math.max(order.indexOf(after.section), 0) : 0;
  const rows: Row[] = [];
  for (let i = start; i < order.length && rows.length <= limit; i++) {
    const within = after && order[i] === after.section ? after : undefined;
    rows.push(...sectionPage(q, order[i]!, within, limit + 1 - rows.length, now, scope, accountId));
  }
  return rows;
}

/** Indexed SQL counts for the sidebar badges: active Needs you on Home, and unread Everything else across visible mail. */
function recordCountsSql(
  q: StoreReader,
  now: number,
  accountId?: string,
): { needsYou: number; everythingElse: number } {
  const acct = accountId === undefined ? '' : ' AND r.account_id = ?';
  const acctParams = accountId === undefined ? [] : [accountId];
  const needsYou =
    q.get<{ n: number }>(
      `SELECT count(*) AS n
      FROM thread_record r INDEXED BY thread_record_home
      CROSS JOIN threads t ON t.id = r.thread_id
      ${HOME_JOIN}
      WHERE r.section = 'needsYou' AND r.treatment <> 'hidden'${acct} AND ${HOME_MEMBER}`,
      ...acctParams,
      now,
    )?.n ?? 0;
  const everythingElse =
    q.get<{ n: number }>(
      `SELECT count(*) AS n
      FROM thread_record r INDEXED BY thread_record_home
      CROSS JOIN threads t ON t.id = r.thread_id
      JOIN accounts a ON a.id = t.account_id
      WHERE r.section = 'everythingElse' AND t.unread_count > 0${acct} AND ${ALL_MEMBER}`,
      ...acctParams,
    )?.n ?? 0;
  return { needsYou, everythingElse };
}

/** The sections as the resolver tries them: the loaded `home` file's order, then the other section files by name. */
async function loadedOrder(ctx: MethodContext): Promise<readonly string[]> {
  const service = await ctx.services.blocks?.open();
  if (!service) return DEFAULT_HOME_ORDER;
  return compileBlocks(loadedBlocks(service.loader.current())).sections.map(s => s.name);
}

export async function recordHome(
  args: Input<'Record/home'>,
  ctx: MethodContext,
): Promise<Output<'Record/home'>> {
  const limit = args.limit ?? PAGE;
  const scope: RecordScope = args.scope ?? 'home';
  const accountId = args.accountId;
  const listed = args.section ? [args.section] : await loadedOrder(ctx);
  const now = ctx.services.clock?.now() ?? Date.now();
  const { order, page, next, counts } = ctx.services.store.read(q => {
    const order = args.section ? [args.section] : homeOrder(q, listed, now, scope, accountId);
    const rows = feedPage(q, order, cursorOf(args.after), limit, now, scope, accountId);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const counts = args.after === undefined ? recordCountsSql(q, now, accountId) : undefined;
    const next =
      rows.length > limit && last
        ? cursorText({
            section: last.section,
            date: last.sort_date,
            threadId: last.thread_id,
            due: scope === 'home' ? (last.due_date ?? UNDATED) : UNDATED,
          })
        : undefined;
    return { order, page, next, counts };
  });
  const invites = await resolveThreadInvites(
    ctx.services,
    page.map(r => ({ threadId: r.thread_id, accountId: r.account_id })),
  );
  const out: Output<'Record/home'> = {
    order,
    records: page.map(r => panelRecord(r, now, invites.get(r.thread_id))),
  };
  if (counts !== undefined) out.counts = counts;
  if (next !== undefined) out.next = next;
  return out;
}

export function receiptOf(store: StorePort, opId: string, seq: number, undoable: boolean): Receipt {
  return { opId, appliedState: { dbEpoch: store.dbEpoch, seq }, undoable };
}

function currentJob(q: StoreReader, accountId: string, remoteId: string) {
  return q.get<{ job: RecordWrite['job'] }>(
    'SELECT r.job FROM thread_record r JOIN threads t ON t.id = r.thread_id WHERE t.account_id = ? AND t.remote_id = ?',
    accountId,
    remoteId,
  )?.job;
}

export function recordCorrect(
  args: Input<'Record/correct'>,
  ctx: MethodContext,
): Output<'Record/correct'> {
  const store = ctx.services.store;
  const { accountId, remoteId, job } = store.read(q => {
    const parts = target(q, args.conversationId);
    return { ...parts, job: args.job ?? currentJob(q, parts.accountId, parts.remoteId) ?? 'other' };
  });
  const result = correct(store, args.opId, {
    accountId,
    remoteThreadId: remoteId,
    job,
    section: args.section,
    treatment: args.treatment,
  });
  const undo = result.undo && {
    conversationId: args.conversationId,
    historyId: result.undo.historyId,
    newest: store.read(q => newestHistory(q, threadRow(q, accountId, remoteId))),
  };
  return {
    receipt: receiptOf(store, args.opId, result.seq, undo !== null),
    undo,
    offers: wireOffers(result.offers, ctx),
  };
}

/** A sender offer names an address: only for a caller that may read mail. */
export const mayNameSender = (ctx: MethodContext) => ctx.caller?.scopes.includes('read') === true;

/** The offers as the contract carries them: each block file as JSON text. */
export function wireOffers(offers: readonly BlockOffer[], ctx: MethodContext) {
  return offers
    .filter(o => o.scope !== 'sender' || mayNameSender(ctx))
    .map(o => ({
      scope: o.scope,
      kind: o.file.kind as 'section' | 'treatment',
      name: o.file.name,
      block: JSON.stringify(o.file.block),
    }));
}

export function recordUndo(args: Input<'Record/undo'>, ctx: MethodContext): Output<'Record/undo'> {
  const store = ctx.services.store;
  const { accountId, remoteId } = store.read(q => target(q, args.undo.conversationId));
  const write = {
    kind: 'recordRestore',
    accountId,
    remoteThreadId: remoteId,
    historyId: args.undo.historyId,
    newest: args.undo.newest,
  } as const;
  try {
    const { seq } = store.commit({ opId: args.opId, origin: 'local', writes: [write] });
    return { receipt: receiptOf(store, args.opId, seq, false) };
  } catch (error) {
    if (!(error instanceof StoreError && error.code === 'conflict')) throw error;
    throw new ContractError({
      type: 'conflict',
      message: 'This conversation changed after that correction, so it was not undone.',
    });
  }
}

function auditRecordCall(ctx: MethodContext, method: string, targetId: string): void {
  const writes = auditWrites(ctx.caller, method, targetId);
  if (writes.length) ctx.services.store.commit({ opId: nonce(ctx), origin: 'local', writes });
}

function assertAnswerable(linked: LinkedInvite): void {
  if (linked.readOnly) {
    throw new ContractError({
      type: 'unsupported',
      message: 'This calendar is read-only, so events on it cannot be changed.',
      reasonCode: 'calendar.readOnly',
    });
  }
  if (linked.cancelled) {
    throw new ContractError({
      type: 'conflict',
      message: 'This event was cancelled, so it cannot be answered.',
      reasonCode: 'calendar.cancelled',
    });
  }
  if (!linked.panel.canAnswer) {
    throw new ContractError({
      type: 'unsupported',
      message: 'You cannot reply to this invitation.',
      reasonCode: 'calendar.cannotRsvp',
    });
  }
}

function liveThreadRow(q: StoreReader, accountId: string, remoteId: string): number {
  const row = q.get<{ id: number }>(
    `SELECT t.id
     FROM threads t
     JOIN accounts a ON a.id = t.account_id AND a.status <> 'removing'
     WHERE t.account_id = ? AND t.remote_id = ?`,
    accountId,
    remoteId,
  );
  if (!row)
    throw new ContractError({ type: 'notFound', message: 'That conversation is not in Aplos.' });
  return row.id;
}

export async function recordRsvp(
  args: Input<'Record/rsvp'>,
  ctx: MethodContext,
): Promise<Output<'Record/rsvp'>> {
  const { accountId, threadId } = ctx.services.store.read(q => {
    const parts = target(q, args.conversationId);
    return {
      accountId: parts.accountId,
      threadId: liveThreadRow(q, parts.accountId, parts.remoteId),
    };
  });
  const linked = await resolveThreadInvite(ctx.services, accountId, threadId);
  if (!linked) {
    throw new ContractError({
      type: 'notFound',
      message: 'This conversation has no linked calendar invitation.',
    });
  }
  assertAnswerable(linked);
  const notify = args.notify ?? true;
  const scope = linked.recurrenceId ? 'occurrence' : 'series';
  const call: HeldCall = {
    op: 'rsvp',
    account: linked.accountId,
    ref: {
      calendarRemoteId: linked.calendarRemoteId,
      remoteId: linked.remoteId,
      ...(linked.recurrenceId ? { recurrenceId: linked.recurrenceId } : {}),
      ...(linked.etag ? { etag: linked.etag } : {}),
      scope,
    },
    response: toCalendarRsvp(args.answer),
    opts: { notify },
  };
  const holds = ctx.services.calendarHolds;
  if (holds && notify) {
    const held = await holds.hold({
      opId: args.opId,
      method: 'Record/rsvp',
      targets: [args.conversationId, linked.eventId],
      call,
    });
    auditRecordCall(ctx, 'Record/rsvp', args.opId);
    return held;
  }
  const result = await runCall(ctx.services.calendar, call);
  if (result.kind === 'conflict') {
    throw new ContractError({
      type: 'conflict',
      message: 'This event changed elsewhere. The newer version is shown; make your change again.',
      reasonCode: 'calendar.conflict',
    });
  }
  auditRecordCall(ctx, 'Record/rsvp', args.opId);
  return receiptOf(ctx.services.store, args.opId, ctx.services.store.seq(), false);
}
