import type { ModelRef } from '@aplos/contract';
import type { EngineServices } from '../../runtime/services';
import type { StoreReader } from '../../store/port';
import type { SqlValue } from '../../store/sql';
import { FLAG, type CommitRun } from '../../store/commit';
import { readBody } from '../../store/bodies';
import { decisionInput } from '../../store/ingest';
import { hexId } from '../../sync/connect-sessions';
import { AiCallError } from '../host';
import { localDay } from '../providers';
import { fromPerson, type RecordWrite } from '../record';
import { decideMany, DEFAULT_DECIDER_CONFIG, sureJobOf } from '../decider';
import type {
  DeciderConfig,
  DeciderDeps,
  DeciderEmail,
  DeciderItem,
  DeciderUsage,
} from '../decider/types';
import { plain, rateLimitWait } from './execute';
import { blocksPart, conversationFacts, decideBlocks, type DecideBlocks } from './decide-blocks';
import { aiSettings, backgroundGate, keyed } from './gate';
import { enqueue, type JobRow } from './jobs';
import { meteredChat } from './runtime';
import type { SlowDeps, SlowSource } from './redo';

/**
 * The decider on new mail (RETHINK.md Part 1 item 10): a sync commit's ingest sentinel queues one `decide` job per
 * conversation whose plain-facts record is from a new email; the runner runs every due one in a single
 * `decideMany` and writes the model's records over the plain facts. The blocks (`decide-blocks.ts`) give each one its
 * topics, the facts to copy, and its section and treatment once the model has answered.
 */

const DECIDE_PRIORITY = 1;
const MAX_ATTEMPTS = 5;
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

interface DecidePayload {
  accountId: string;
  remoteThreadId: string;
  decidedFrom: string;
}

export type DecideOutcome =
  | { state: 'done'; lastError?: string; wrote?: boolean }
  | { state: 'skipped' | 'dead'; lastError?: string }
  | { state: 'failed'; lastError: string; nextAt: number }
  | { state: 'release'; code: string; nextAt?: number };

/** The decider's models from Settings → AI: the Summaries provider; on Groq, the DECISIONS.md pair. */
function models(model: ModelRef): { decisions: ModelRef; thinking: ModelRef } {
  if (model.provider === DEFAULT_DECIDER_CONFIG.decisions.provider)
    return {
      decisions: DEFAULT_DECIDER_CONFIG.decisions,
      thinking: DEFAULT_DECIDER_CONFIG.thinking,
    };
  return { decisions: model, thinking: model };
}

/** The config when background AI may read mail and the provider has a key; undefined means the facts stand. */
export function deciderConfig(services: EngineServices): DeciderConfig | undefined {
  const gate = backgroundGate(services, 'summaries');
  if (!gate.ok || !keyed(services, gate.model)) return undefined;
  const ai = aiSettings(services);
  const paid = Object.entries(ai.providers).flatMap(([id, p]) => (p?.paid ? [id] : []));
  return {
    ...DEFAULT_DECIDER_CONFIG,
    ...models(gate.model),
    enabled: ai.background,
    dailyCap: ai.dailyCap,
    paid,
  };
}

interface Stored {
  thread_id: number;
  decided_from: string;
  decided_by: string;
  seen_upto: string | null;
  [k: string]: SqlValue;
}

function storedRecord(q: StoreReader, accountId: string, remoteThreadId: string) {
  return q.get<Stored>(
    `SELECT r.thread_id, r.decided_from, r.decided_by, r.seen_upto FROM thread_record r
    JOIN threads t ON t.id = r.thread_id WHERE t.account_id = ? AND t.remote_id = ?`,
    accountId,
    remoteThreadId,
  );
}

/**
 * A plain-facts record from a new email gets one `decide` job; the key makes a replay a no-op.
 * False means no live job can decide it, so a rule waiting for its topics must fall back to the fixed fields.
 */
export function queueDecide(
  services: EngineServices,
  accountId: string,
  remoteThreadId: string,
): boolean {
  if (!deciderConfig(services) || !backgroundGate(services, 'summaries', accountId).ok)
    return false;
  return enqueueDecide(services, accountId, remoteThreadId);
}

const CATCH_UP_LIMIT = 100;

/**
 * The `ai:backfill` half: mail stored before the runner loaded, or before AI was switched on, gets the same job.
 * Only the newest plain-facts records on AI-allowed accounts are queued; the rest are returned so a deferred rule
 * can fall back instead of waiting for a pass that is not coming. The singleton key makes a re-run a no-op.
 */
export function catchUpDecides(services: EngineServices): string[] {
  const rows = services.store.read(q =>
    q.all<{ account_id: string; remote_id: string; job_state: string | null }>(
      `SELECT t.account_id, t.remote_id, j.state AS job_state
      FROM thread_record r JOIN threads t ON t.id = r.thread_id
      JOIN accounts a ON a.id = t.account_id AND a.ai_allowed = 1
      LEFT JOIN jobs j ON j.key = 'decide:' || t.account_id || ':' || t.remote_id || ':' || r.decided_from
      WHERE r.decided_by = 'facts'
      ORDER BY t.last_date DESC`,
    ),
  );
  const canDecide = Boolean(deciderConfig(services));
  const waiting: string[] = [];
  let candidates = 0;
  rows.forEach(r => {
    const live = r.job_state === 'queued' || r.job_state === 'running' || r.job_state === 'failed';
    if (!r.job_state) candidates += 1;
    const open = canDecide && backgroundGate(services, 'summaries', r.account_id).ok;
    const queued =
      open &&
      (live ||
        (!r.job_state &&
          candidates <= CATCH_UP_LIMIT &&
          enqueueDecide(services, r.account_id, r.remote_id)));
    if (!queued) waiting.push(`${r.account_id}:${r.remote_id}`);
  });
  return waiting;
}

function enqueueDecide(
  services: EngineServices,
  accountId: string,
  remoteThreadId: string,
): boolean {
  const stored = services.store.read(q => storedRecord(q, accountId, remoteThreadId));
  if (stored?.decided_by !== 'facts') return false;
  const key = `decide:${accountId}:${remoteThreadId}:${stored.decided_from}`;
  const existing = services.store.read(q =>
    q.get<Pick<JobRow, 'state'>>('SELECT state FROM jobs WHERE key = ?', key),
  );
  if (existing)
    return (
      existing.state === 'queued' || existing.state === 'running' || existing.state === 'failed'
    );
  const row = enqueue(
    services,
    `ai-decide-${stored.thread_id}-${hexId(services.randomBytes, 'q')}`,
    {
      kind: 'decide',
      key,
      priority: DECIDE_PRIORITY,
      nextAt: services.clock.now(),
      payload: { accountId, remoteThreadId, decidedFrom: stored.decided_from },
    },
  );
  return row.state === 'queued' || row.state === 'running' || row.state === 'failed';
}

/** `decisionInput` reads through a commit's statements; a plain reader answers the same two calls. */
function readerRun(q: StoreReader) {
  const q2 = (sql: string) => ({
    get: (...params: SqlValue[]) => q.get(sql, ...params),
    all: (...params: SqlValue[]) => q.all(sql, ...params),
  });
  return { q: q2 } as unknown as CommitRun;
}

function emailsOf(q: StoreReader, accountId: string, threadId: number): DeciderEmail[] {
  const rows = q.all<{ remote_id: string; snippet: string | null }>(
    `SELECT remote_id, snippet FROM messages WHERE thread_id = ? AND (flags & ${FLAG.draft}) = 0
    ORDER BY internal_date, id`,
    threadId,
  );
  return rows.map(m => {
    const body = readBody(q, accountId, m.remote_id);
    const text = body?.text ?? (body?.html ? plain(body.html) : (m.snippet ?? ''));
    return { remoteId: m.remote_id, text };
  });
}

/** The conversation as queued; undefined when a newer email or a correction landed since. */
function itemOf(
  q: StoreReader,
  p: DecidePayload,
  blocks: DecideBlocks,
  now: number,
): DeciderItem | undefined {
  const stored = storedRecord(q, p.accountId, p.remoteThreadId);
  if (stored?.decided_by !== 'facts' || stored.decided_from !== p.decidedFrom) return undefined;
  const decision = decisionInput(readerRun(q), stored.thread_id, p.accountId, true);
  if (decision?.messageRemoteId !== p.decidedFrom) return undefined;
  const emails = emailsOf(q, p.accountId, stored.thread_id);
  const at = emails.findIndex(e => e.remoteId === p.decidedFrom);
  if (at < 0) return undefined;
  const facts = conversationFacts(q, stored.thread_id, p.decidedFrom);
  const known = {
    pinned: sureJobOf(decision.input, emails[at].text),
    person: fromPerson(decision.input),
  };
  return {
    ...blocksPart(blocks, facts, known, now),
    accountId: p.accountId,
    remoteThreadId: p.remoteThreadId,
    newest: emails[at],
    input: decision.input,
    earlier: emails.slice(0, at),
    seenUpTo: stored.seen_upto,
    current: { decidedBy: 'facts' },
  };
}

function payloadOf(row: JobRow): DecidePayload | undefined {
  try {
    const p = JSON.parse(row.payload) as Partial<DecidePayload>;
    const ok = [p.accountId, p.remoteThreadId, p.decidedFrom].every(v => typeof v === 'string');
    return ok ? (p as DecidePayload) : undefined;
  } catch {
    return undefined;
  }
}

/** The background `ai_usage` rows; `meteredChat` writes them, so `add` has nothing left to count. */
function storeUsage(services: EngineServices): DeciderUsage {
  return {
    spent: day =>
      services.store.read(q =>
        q
          .all<{ t: number }>(
            "SELECT tokens_in + tokens_out AS t FROM ai_usage WHERE day = ? AND lane = 'background'",
            day,
          )
          .reduce((sum, r) => sum + r.t, 0),
      ),
    add: () => undefined,
  };
}

/** After one of these, the rest of the run's batches are not sent. */
const STOPS = new Set(['rateLimited', 'dailyLimit', 'gatePaused']);

interface CallState {
  failure?: string;
  retryAfterMs?: number;
}

/** What the run was started for: the batches go only while Settings still pick the same models and plans. */
interface Run {
  config: DeciderConfig;
  accounts: ReadonlySet<string>;
}

const choiceOf = (c: DeciderConfig) =>
  JSON.stringify([c.decisions, c.thinking, [...(c.paid ?? [])].sort()]);

/** Consent, background AI, the model choice and every account in the run are re-checked before each batch leaves. */
function stillAllowed(services: EngineServices, run: Run) {
  const now = deciderConfig(services);
  if (!now || choiceOf(now) !== choiceOf(run.config)) return false;
  return [...run.accounts].every(a => backgroundGate(services, 'summaries', a).ok);
}

function refuse(state: CallState, services: EngineServices, run: Run) {
  if (state.failure && STOPS.has(state.failure))
    return new AiCallError(
      state.failure as AiCallError['code'],
      'The decider stopped for this run.',
    );
  if (!stillAllowed(services, run)) {
    state.failure = 'gatePaused';
    return new AiCallError('gatePaused', 'Background AI is paused.');
  }
  return undefined;
}

/** Deps over the metered call; `state` keeps the last call's error class. */
function depsOf(services: EngineServices, run: Run) {
  const state: CallState = {};
  const transport = services.ai.transport();
  const deps: DeciderDeps = {
    transport: {
      keySource: provider => transport.keySource(provider as never),
      chat: async ({ model, ...req }) => {
        const refused = refuse(state, services, run);
        if (refused) throw refused;
        try {
          return await meteredChat(
            services,
            { feature: 'summaries', model, lane: 'background' },
            req,
          );
        } catch (error) {
          state.failure = error instanceof AiCallError ? error.code : 'invalid';
          state.retryAfterMs = error instanceof AiCallError ? error.retryAfterMs : undefined;
          throw error;
        }
      },
    },
    usage: storeUsage(services),
    now: () => services.clock.now(),
  };
  return { deps, state };
}

/** A redo's conversation as the queue would ask it, from the email its record was decided from. */
function slowItem(q: StoreReader, accountId: string, remoteThreadId: string) {
  const stored = storedRecord(q, accountId, remoteThreadId);
  if (!stored) return undefined;
  const decision = decisionInput(readerRun(q), stored.thread_id, accountId, true);
  if (decision?.messageRemoteId !== stored.decided_from) return undefined;
  const emails = emailsOf(q, accountId, stored.thread_id);
  const at = emails.findIndex(e => e.remoteId === stored.decided_from);
  if (at < 0) return undefined;
  return {
    accountId,
    remoteThreadId,
    newest: emails[at],
    input: decision.input,
    earlier: emails.slice(0, at),
    seenUpTo: stored.seen_upto,
  };
}

/** The block redo's slow speed (Part 3 item 33), over the queue's gated, metered calls; none while the facts stand. */
export function slowDeps(services: EngineServices): SlowDeps | undefined {
  const config = deciderConfig(services);
  if (!config) return undefined;
  // Every account asked about is checked again before each call, as the queue's run does.
  const accounts = new Set<string>();
  const { deps } = depsOf(services, { config, accounts });
  const source: SlowSource = {
    item: (accountId, remoteThreadId) => {
      if (!backgroundGate(services, 'summaries', accountId).ok) return undefined;
      const item = services.store.read(q => slowItem(q, accountId, remoteThreadId));
      if (item) accounts.add(accountId);
      return item;
    },
  };
  return { config, decider: deps, source };
}

function tomorrow(now: number) {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/** A row the model did not decide: a spent cap waits for tomorrow, a failed call retries, else the facts stand. */
function undecided(
  services: EngineServices,
  row: JobRow,
  config: DeciderConfig,
  call: CallState,
): DecideOutcome {
  const now = services.clock.now();
  const failure = call.failure;
  const capped =
    config.dailyCap.enabled && storeUsage(services).spent(localDay(now)) >= config.dailyCap.tokens;
  if (capped || failure === 'dailyLimit')
    return { state: 'release', code: 'dailyLimit', nextAt: tomorrow(now) };
  if (failure === 'rateLimited')
    return {
      state: 'release',
      code: 'rateLimited',
      nextAt: now + rateLimitWait(call.retryAfterMs),
    };
  if (failure === 'gatePaused') return { state: 'release', code: 'gatePaused' };
  if (!failure) return { state: 'done' };
  const lastError = JSON.stringify({ reasonCode: `ai.${failure}` });
  if (row.attempts + 1 >= MAX_ATTEMPTS) return { state: 'dead', lastError };
  return { state: 'failed', lastError, nextAt: now + RETRY_MS[Math.min(row.attempts, 3)] };
}

const byModel = (w: RecordWrite | undefined) =>
  w?.decidedBy === 'decisions' || w?.decidedBy === 'thinking';

function commitRecords(services: EngineServices, writes: RecordWrite[]) {
  if (!writes.length) return;
  services.store.commit({
    opId: `ai-decided-${services.clock.now()}-${hexId(services.randomBytes, 'd')}`,
    origin: 'system',
    writes,
  });
}

/** Runs every claimed `decide` row in one `decideMany`; one outcome per row, in order. */
export async function runDecides(
  services: EngineServices,
  rows: readonly JobRow[],
): Promise<DecideOutcome[]> {
  const config = deciderConfig(services);
  if (!config) return rows.map(() => ({ state: 'skipped' }));
  const blocks = await decideBlocks(services);
  const now = services.clock.now();
  const items = services.store.read(q =>
    rows.map(row => {
      const p = payloadOf(row);
      if (!p || !backgroundGate(services, 'summaries', p.accountId).ok) return undefined;
      return itemOf(q, p, blocks, now);
    }),
  );
  const live = items.flatMap((item, i) => (item ? [{ item, i }] : []));
  const accounts = new Set(live.map(l => l.item.accountId));
  const { deps, state } = depsOf(services, { config, accounts });
  const results = await decideMany(
    live.map(l => l.item),
    config,
    deps,
  );
  const outcomes: DecideOutcome[] = rows.map(() => ({ state: 'skipped' }));
  const writes: RecordWrite[] = [];
  live.forEach(({ item, i }, k) => {
    const write = results[k];
    if (write && byModel(write)) {
      writes.push({ ...write, whileFactsFrom: item.newest.remoteId });
      outcomes[i] = { state: 'done', wrote: true };
    } else outcomes[i] = undecided(services, rows[i], config, state);
  });
  commitRecords(services, writes);
  return outcomes;
}
