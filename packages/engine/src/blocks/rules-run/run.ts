/**
 * A rule's actions (RETHINK.md Part 3 items 17 and 25), run on every record a commit placed: at ingest, by the
 * decider and on a redo. Each goes through `Thread/act` like your own triage, so Undo and refusals are the same; "notify
 * me" writes the notification outbox's row. The opId is fixed by the conversation, the email it was decided from and
 * the action, so a redo, a replay or a restart never does an action twice, even one you undid. A rule never sends,
 * forwards or deletes: those actions are refused, and nothing here builds one.
 */
import type { Receipt, ThreadAction } from '@aplos/contract';
import { requireOriginating } from '@aplos/contract/access';
import { ContractError } from '@aplos/contract/contract-error';
import { backgroundGate, keyed } from '../../ai/impl/gate';
import { readRecordsOf, type StoredRecord } from '../../ai/impl/redo-read';
import { budgetOpen } from '../../ai/impl/runtime';
import { setupSessionOpen } from '../../methods/setup';
import type { Caller } from '../../methods/types';
import { MAX_AGE_MS } from '../../outbox/notifications';
import type { EngineServices } from '../../runtime/services';
import type { StoreReader, StoreWrite } from '../../store/port';
import {
  actionKey,
  rulesFor,
  topicClashPossible,
  type CompiledBlocks,
  type RuleClash,
  type RuleRun,
} from '../resolve';
import { fold } from '../resolve/match';
import type { RuleAction } from '../types';

const DAY_MS = 86_400_000;
const OP_ID_MAX = 200;
const NOTIFY_META_PREFIX = 'rule.notify.';
/** Lexicographic upper bound for `NOTIFY_META_PREFIX` (`/` immediately follows `.` in ASCII). */
const NOTIFY_META_END = 'rule.notify/';
/** Bounded durable undo entries kept in `meta` for rule "notify me" actions (oldest pruned FIFO). */
export const NOTIFY_META_MAX = 1_000;
/** The engine acting for your rules: only triage, the scope Undo then asks for. */
export const RULE_CALLER: Caller = { kind: 'host', scopes: ['triage'] };

const ALLOWED: ReadonlySet<string> = new Set([
  'archive',
  'label',
  'markRead',
  'snooze',
  'pin',
  'notify',
]);

/** Where a rule's "notify me" put its row, so its Undo can clear it. */
export interface NotifyTarget {
  accountId: string;
  remoteMessageId: string;
}

export interface RuleDone {
  conversationId: string;
  rules: readonly string[];
  action: RuleAction;
  opId: string;
  /** False when the action had been done already (a redo, a replay, a restart). */
  fresh: boolean;
  notify?: NotifyTarget;
}

export interface RuleRefused {
  conversationId: string;
  rules: readonly string[];
  action: RuleAction;
  reason: string;
}

export interface RuleDeferred {
  conversationId: string;
  rules: readonly string[];
  action: RuleAction;
}

export interface RuleReport {
  done: RuleDone[];
  refused: RuleRefused[];
  /** Fixed-field actions waiting for a pending topic check; a later rule run either does or clashes them. */
  deferred: RuleDeferred[];
  /** Each skipped pair with its rules' names, as `rulesFor` names it. */
  clashes: { conversationId: string; clash: RuleClash }[];
}

/** A stable 53-bit hash (cyrb53), for an opId that would be too long to keep whole. */
function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** One action on one email of a conversation: the same opId every time it is placed. */
export function ruleOpId(
  conversationId: string,
  remoteMessageId: string,
  action: RuleAction,
): string {
  const key = `rule:${conversationId}:${remoteMessageId}:${actionKey(action)}`;
  return key.length <= OP_ID_MAX ? key : `rule:${hash(key)}`;
}

/** The newest live non-Trash/non-Spam inbound email remote id (`readRecordsOf` resolves it). */
function newestOf(rec: StoredRecord): string {
  return rec.messageRemoteId ?? rec.write.decidedFrom;
}

function labelIdOf(q: StoreReader, accountId: string, name: string): string | undefined {
  const wanted = fold(name);
  const found = q
    .all<{ remote_id: string; name: string }>(
      "SELECT remote_id, name FROM folders WHERE account_id = ? AND role IS NULL AND kind IN ('label', 'folder')",
      accountId,
    )
    .find(f => fold(f.name) === wanted);
  return found ? `${accountId}:${found.remote_id}` : undefined;
}

type Planned = { act: ThreadAction } | { notify: true } | { refused: string };

function planned(services: EngineServices, accountId: string, a: RuleAction, now: number): Planned {
  switch (a.do) {
    case 'archive':
      return { act: { type: 'archive' } };
    case 'markRead':
      return { act: { type: 'read' } };
    case 'pin':
      return { act: { type: 'bookmark', on: true } };
    case 'snooze':
      return { act: { type: 'later', until: now + a.days * DAY_MS } };
    case 'notify':
      return { notify: true };
    case 'label': {
      const id = services.store.read(q => labelIdOf(q, accountId, a.label));
      if (id) return { act: { type: 'labels', add: [id], remove: [] } };
      return { refused: `There is no label ${a.label} in this account, so the rule skipped it.` };
    }
  }
}

function refusal(a: RuleAction): string | undefined {
  const name = (a as { do?: unknown }).do;
  if (typeof name === 'string' && ALLOWED.has(name)) return undefined;
  return `A rule cannot ${String(name)}: rules only archive, label, mark read, snooze, pin and notify you.`;
}

const OLD_FOR_BANNER = 'That email is more than a day old, so the rule did not notify you.';

const reasonOf = (error: unknown) =>
  error instanceof ContractError ? error.message : 'Aplos could not do that.';

function staleNotifyMetaKeys(q: StoreReader): string[] {
  const rows = q.all<{ key: string; value: string }>(
    'SELECT key, value FROM meta WHERE key >= ? AND key < ?',
    NOTIFY_META_PREFIX,
    NOTIFY_META_END,
  );
  if (rows.length < NOTIFY_META_MAX) return [];
  const stamped = rows.map(r => {
    let at = 0;
    try {
      const parsed = JSON.parse(r.value) as { at?: unknown };
      if (typeof parsed.at === 'number') at = parsed.at;
    } catch {
      /* treat malformed entry as oldest */
    }
    return { key: r.key, at };
  });
  stamped.sort((a, b) => a.at - b.at);
  return stamped.slice(0, rows.length - NOTIFY_META_MAX + 1).map(r => r.key);
}

function readNotifyTarget(services: EngineServices, opId: string): NotifyTarget | undefined {
  const raw = services.store.read(
    q =>
      q.get<{ value: string }>(
        'SELECT value FROM meta WHERE key = ?',
        `${NOTIFY_META_PREFIX}${opId}`,
      )?.value,
  );
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<NotifyTarget>;
    if (typeof parsed.accountId === 'string' && typeof parsed.remoteMessageId === 'string')
      return { accountId: parsed.accountId, remoteMessageId: parsed.remoteMessageId };
  } catch {
    return undefined;
  }
  return undefined;
}

function notifyOnce(
  services: EngineServices,
  opId: string,
  target: NotifyTarget,
  now: number,
): boolean {
  const already = services.store.read(q =>
    q.get('SELECT 1 AS one FROM commits WHERE op_id = ?', opId),
  );
  if (already) return false;
  const stale = services.store.read(staleNotifyMetaKeys);
  const writes: StoreWrite[] = [
    { kind: 'notification', op: 'rule', ...target },
    {
      kind: 'meta',
      key: `${NOTIFY_META_PREFIX}${opId}`,
      value: JSON.stringify({ ...target, at: now }),
    },
    ...stale.map(key => ({ kind: 'meta' as const, key, value: null })),
  ];
  const result = services.store.commit({ opId, origin: 'local', writes });
  return !result.replayed;
}

function perform(
  services: EngineServices,
  rec: StoredRecord,
  run: RuleRun,
  now: number,
  report: RuleReport,
) {
  const { accountId, remoteThreadId } = rec.write;
  const newest = newestOf(rec);
  const conversationId = `${accountId}:${remoteThreadId}`;
  const base = { conversationId, rules: run.rules, action: run.action };
  const refused = refusal(run.action);
  if (refused) return void report.refused.push({ ...base, reason: refused });
  const opId = ruleOpId(conversationId, newest, run.action);
  try {
    const plan = planned(services, accountId, run.action, now);
    if ('refused' in plan) return void report.refused.push({ ...base, reason: plan.refused });
    if ('notify' in plan) {
      if (now - rec.conversation.facts.date > MAX_AGE_MS)
        return void report.refused.push({ ...base, reason: OLD_FOR_BANNER });
      const notify = { accountId, remoteMessageId: newest };
      const fresh = notifyOnce(services, opId, notify, now);
      return void report.done.push({ ...base, opId, fresh, notify });
    }
    const before = services.store.seq();
    services.threadOps.act({ opId, ids: [conversationId], action: plan.act }, RULE_CALLER);
    report.done.push({ ...base, opId, fresh: services.store.seq() > before });
  } catch (error) {
    report.refused.push({ ...base, reason: reasonOf(error) });
  }
}

/** A runnable decide job for this facts record, or a due ingest/backfill wake that can still enqueue one now. */
const DECIDE_PENDING_SQL = `SELECT 1 AS one FROM jobs
  WHERE (state = 'running' OR (state = 'queued' AND (next_at IS NULL OR next_at <= ?))) AND (
    (kind = 'decide' AND key = ?)
    OR (kind = 'wake' AND (key = ? OR key = 'ai:backfill'))
  ) LIMIT 1`;

/** Whether the decider is consented, keyed and allowed to read this account now. */
function deciderCanStart(services: EngineServices, accountId: string) {
  try {
    const gate = backgroundGate(services, 'sorting', accountId);
    return gate.ok && keyed(services, gate.model);
  } catch {
    return false;
  }
}

/**
 * Whether a plain-facts record still has an actively runnable topic/kind/job check coming right now. AI off, a
 * keyless provider, an open setup session, a spent daily cap, a decided record, a paused/future-backed-off job
 * and a missing/dead job all answer no, so a conflicting fixed-field action runs instead of stalling.
 */
function decidePassPending(services: EngineServices, rec: StoredRecord, now: number) {
  const { accountId, remoteThreadId, decidedFrom, decidedBy } = rec.write;
  if (decidedBy !== 'facts' || setupSessionOpen() || !budgetOpen(services)) return false;
  if (!deciderCanStart(services, accountId)) return false;
  const decideKey = `decide:${accountId}:${remoteThreadId}:${decidedFrom}`;
  const wakeKey = `ingest:${accountId}:${remoteThreadId}`;
  return Boolean(services.store.read(q => q.get(DECIDE_PENDING_SQL, now, decideKey, wakeKey)));
}

/** Runs the rules that match each conversation's record now; topic rules only where AI is on for its account. */
export function runRules(
  services: EngineServices,
  compiled: CompiledBlocks,
  conversationIds: readonly string[],
): RuleReport {
  const report: RuleReport = { done: [], refused: [], deferred: [], clashes: [] };
  if (!compiled.rules.length) return report;
  const records = services.store.read(q => readRecordsOf(q, conversationIds));
  const ai = new Map<string, boolean>();
  const aiOn = (accountId: string) => {
    if (!ai.has(accountId)) ai.set(accountId, backgroundGate(services, 'sorting', accountId).ok);
    return ai.get(accountId)!;
  };
  const now = services.clock.now();
  for (const rec of records) {
    try {
      const options = { ai: aiOn(rec.write.accountId), now };
      const outcome = rulesFor(compiled, rec.conversation, options);
      const conversationId = `${rec.write.accountId}:${rec.write.remoteThreadId}`;
      for (const clash of outcome.clashes) report.clashes.push({ conversationId, clash });
      const candidates = new Set(
        outcome.run.filter(run =>
          topicClashPossible(compiled, rec.conversation, options, run.action),
        ),
      );
      const waitForTopics = candidates.size > 0 && decidePassPending(services, rec, now);
      for (const run of outcome.run) {
        if (waitForTopics && candidates.has(run)) {
          report.deferred.push({ conversationId, rules: run.rules, action: run.action });
          continue;
        }
        perform(services, rec, run, now, report);
      }
    } catch {
      // Isolate per-record errors so one bad record never aborts the rest of the batch.
    }
  }
  return report;
}

/** A rule's Undo: `Operation/undo` for a triage action, and clearing the row for "notify me". */
export function undoRule(
  services: EngineServices,
  args: { opId: string; undoOpId: string },
  notify: NotifyTarget | undefined,
  caller: Caller = RULE_CALLER,
): Receipt {
  const target = notify ?? readNotifyTarget(services, args.opId);
  if (!target) return services.threadOps.undo(args, caller);
  if (args.undoOpId === args.opId)
    throw new ContractError({
      type: 'validation',
      message: 'An undo needs an id of its own.',
    });
  requireOriginating(caller, { scope: 'triage', method: 'Thread/act' });
  const result = services.store.commit({
    opId: args.undoOpId,
    origin: 'local',
    writes: [
      { kind: 'notification', op: 'unrule', ...target },
      { kind: 'meta', key: `${NOTIFY_META_PREFIX}${args.opId}`, value: null },
    ],
  });
  return {
    opId: args.undoOpId,
    appliedState: { dbEpoch: result.dbEpoch, seq: result.seq },
    undoable: false,
  };
}
