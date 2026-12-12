/**
 * A rule's actions (RETHINK.md Part 3 items 17 and 25), run on every record a commit placed: at ingest, by the
 * decider and on a redo. Each goes through `Thread/act` like your own triage, so Undo and refusals are the same; "notify
 * me" writes the notification outbox's row. The opId is fixed by the conversation, the email it was decided from and
 * the action, so a redo, a replay or a restart never does an action twice, even one you undid. A rule never sends,
 * forwards or deletes: those actions are refused, and nothing here builds one.
 */
import type { Receipt, ThreadAction } from '@aplos/contract';
import { ContractError } from '@aplos/contract/contract-error';
import { backgroundGate, keyed } from '../../ai/impl/gate';
import { readRecordsOf, type StoredRecord } from '../../ai/impl/redo-read';
import type { Caller } from '../../methods/types';
import { MAX_AGE_MS } from '../../outbox/notifications';
import type { EngineServices } from '../../runtime/services';
import { FLAG } from '../../store/commit';
import type { StoreReader } from '../../store/port';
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

const NEWEST = `SELECT m.remote_id FROM messages m JOIN threads t ON t.id = m.thread_id
  WHERE t.account_id = ? AND t.remote_id = ? AND (m.flags & ${FLAG.fromMe | FLAG.draft}) = 0 ORDER BY m.internal_date DESC, m.id DESC LIMIT 1`;

/** The conversation's newest email to you (your own replies are not new mail); a correction keeps `decidedFrom` on an older one. */
function newestOf(services: EngineServices, rec: StoredRecord): string {
  const { accountId, remoteThreadId, decidedFrom } = rec.write;
  const row = services.store.read(q =>
    q.get<{ remote_id: string }>(NEWEST, accountId, remoteThreadId),
  );
  return row?.remote_id ?? decidedFrom;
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

function notifyOnce(services: EngineServices, opId: string, target: NotifyTarget): boolean {
  const result = services.store.commit({
    opId,
    origin: 'local',
    writes: [{ kind: 'notification', op: 'rule', ...target }],
  });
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
  const newest = newestOf(services, rec);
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
      const fresh = notifyOnce(services, opId, notify);
      return void report.done.push({ ...base, opId, fresh, notify });
    }
    const before = services.store.seq();
    services.threadOps.act({ opId, ids: [conversationId], action: plan.act }, RULE_CALLER);
    report.done.push({ ...base, opId, fresh: services.store.seq() > before });
  } catch (error) {
    report.refused.push({ ...base, reason: reasonOf(error) });
  }
}

/** A decide job for this facts record, or an ingest/backfill wake that can still enqueue one. */
const DECIDE_PENDING_SQL = `SELECT 1 AS one FROM jobs
  WHERE state IN ('queued', 'running', 'failed') AND (
    (kind = 'decide' AND key = ?)
    OR (kind = 'wake' AND (key = ? OR key = 'ai:backfill'))
  ) LIMIT 1`;

/** Whether the decider is consented, keyed and allowed to read this account now. */
function deciderCanStart(services: EngineServices, accountId: string) {
  const gate = backgroundGate(services, 'summaries', accountId);
  return gate.ok && keyed(services, gate.model);
}

/**
 * Whether a plain-facts record still has a topic check coming. AI off, a keyless provider, a decided record and a
 * missing/dead job all answer no, so a conflicting fixed-field action must run rather than wait forever.
 */
function decidePassPending(services: EngineServices, rec: StoredRecord) {
  const { accountId, remoteThreadId, decidedFrom, decidedBy } = rec.write;
  if (decidedBy !== 'facts' || !deciderCanStart(services, accountId)) return false;
  const decideKey = `decide:${accountId}:${remoteThreadId}:${decidedFrom}`;
  const wakeKey = `ingest:${accountId}:${remoteThreadId}`;
  return Boolean(services.store.read(q => q.get(DECIDE_PENDING_SQL, decideKey, wakeKey)));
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
    if (!ai.has(accountId)) ai.set(accountId, backgroundGate(services, 'summaries', accountId).ok);
    return ai.get(accountId)!;
  };
  const now = services.clock.now();
  for (const rec of records) {
    const options = { ai: aiOn(rec.write.accountId), now };
    const outcome = rulesFor(compiled, rec.conversation, options);
    const conversationId = `${rec.write.accountId}:${rec.write.remoteThreadId}`;
    for (const clash of outcome.clashes) report.clashes.push({ conversationId, clash });
    const candidates = new Set(
      outcome.run.filter(run =>
        topicClashPossible(compiled, rec.conversation, options, run.action),
      ),
    );
    const waitForTopics = candidates.size > 0 && decidePassPending(services, rec);
    for (const run of outcome.run) {
      if (waitForTopics && candidates.has(run)) {
        report.deferred.push({ conversationId, rules: run.rules, action: run.action });
        continue;
      }
      perform(services, rec, run, now, report);
    }
  }
  return report;
}

/** A rule's Undo: `Operation/undo` for a triage action, and clearing the row for "notify me". */
export function undoRule(
  services: EngineServices,
  args: { opId: string; undoOpId: string },
  notify: NotifyTarget | undefined,
): Receipt {
  if (!notify) return services.threadOps.undo(args, RULE_CALLER);
  const result = services.store.commit({
    opId: args.undoOpId,
    origin: 'local',
    writes: [{ kind: 'notification', op: 'unrule', ...notify }],
  });
  return {
    opId: args.undoOpId,
    appliedState: { dbEpoch: result.dbEpoch, seq: result.seq },
    undoable: false,
  };
}
