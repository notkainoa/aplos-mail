import type { ModelRef } from '@aplos/contract';
import type { EngineServices } from '../../runtime/services';
import type { StoreReader } from '../../store/port';
import type { SqlValue } from '../../store/sql';
import { FLAG, type CommitRun } from '../../store/commit';
import { readBody } from '../../store/bodies';
import { decisionInput } from '../../store/ingest';
import { hexId } from '../../sync/connect-sessions';
import { AiCallError } from '../host';
import { localDay, providerRow } from '../providers';
import type { RecordWrite } from '../record';
import { decideMany, DEFAULT_DECIDER_CONFIG } from '../decider';
import type {
  DeciderConfig,
  DeciderDeps,
  DeciderEmail,
  DeciderItem,
  DeciderUsage,
} from '../decider/types';
import { plain } from './execute';
import { aiSettings, backgroundGate } from './gate';
import { enqueue, type JobRow } from './jobs';
import { meteredChat } from './runtime';

/**
 * The decider on new mail (RETHINK.md Part 1 item 10): a sync commit's ingest sentinel queues one `decide` job per
 * conversation whose plain-facts record is from a new email; the runner runs every due one in a single
 * `decideMany` and writes the model's records over the plain facts. Until the block loader lands no treatment and
 * no topics are passed, so each job gets its default shape.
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
  | { state: 'done' | 'skipped' | 'dead'; lastError?: string }
  | { state: 'failed'; lastError: string; nextAt: number }
  | { state: 'release'; code: string; nextAt: number };

/** The decider's models from Settings → AI: the Summaries provider; on Groq, the DECISIONS.md pair. */
function models(model: ModelRef): { decisions: ModelRef; thinking: ModelRef } {
  if (model.provider === DEFAULT_DECIDER_CONFIG.decisions.provider)
    return {
      decisions: DEFAULT_DECIDER_CONFIG.decisions,
      thinking: DEFAULT_DECIDER_CONFIG.thinking,
    };
  return { decisions: model, thinking: model };
}

const keyed = (services: EngineServices, model: ModelRef) =>
  Boolean(providerRow(model.provider)?.keyOptional) ||
  services.ai.transport().keySource(model.provider as never) !== 'none';

/** The config when background AI may read mail and the provider has a key; undefined means the facts stand. */
export function deciderConfig(services: EngineServices): DeciderConfig | undefined {
  const gate = backgroundGate(services, 'summaries');
  if (!gate.ok || !keyed(services, gate.model)) return undefined;
  const ai = aiSettings(services);
  return {
    ...DEFAULT_DECIDER_CONFIG,
    ...models(gate.model),
    enabled: ai.background,
    dailyCap: ai.dailyCap,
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

/** A plain-facts record from a new email gets one `decide` job; the key makes a replay a no-op. */
export function queueDecide(services: EngineServices, accountId: string, remoteThreadId: string) {
  if (!deciderConfig(services) || !backgroundGate(services, 'summaries', accountId).ok) return;
  const stored = services.store.read(q => storedRecord(q, accountId, remoteThreadId));
  if (stored?.decided_by !== 'facts') return;
  const key = `decide:${accountId}:${remoteThreadId}:${stored.decided_from}`;
  enqueue(services, `ai-decide-${stored.thread_id}-${hexId(services.randomBytes, 'q')}`, {
    kind: 'decide',
    key,
    priority: DECIDE_PRIORITY,
    nextAt: services.clock.now(),
    payload: { accountId, remoteThreadId, decidedFrom: stored.decided_from },
  });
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
function itemOf(q: StoreReader, p: DecidePayload): DeciderItem | undefined {
  const stored = storedRecord(q, p.accountId, p.remoteThreadId);
  if (stored?.decided_by !== 'facts' || stored.decided_from !== p.decidedFrom) return undefined;
  const decision = decisionInput(readerRun(q), stored.thread_id, p.accountId, true);
  if (decision?.messageRemoteId !== p.decidedFrom) return undefined;
  const emails = emailsOf(q, p.accountId, stored.thread_id);
  const at = emails.findIndex(e => e.remoteId === p.decidedFrom);
  if (at < 0) return undefined;
  return {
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

/** Deps over the metered call; `failure` keeps the last call's error class. */
function depsOf(services: EngineServices) {
  const state: { failure?: string } = {};
  const transport = services.ai.transport();
  const deps: DeciderDeps = {
    transport: {
      keySource: provider => transport.keySource(provider as never),
      chat: async ({ model, ...req }) => {
        try {
          return await meteredChat(
            services,
            { feature: 'summaries', model, lane: 'background' },
            req,
          );
        } catch (error) {
          state.failure = error instanceof AiCallError ? error.code : 'invalid';
          throw error;
        }
      },
    },
    usage: storeUsage(services),
    now: () => services.clock.now(),
  };
  return { deps, state };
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
  failure: string | undefined,
): DecideOutcome {
  const now = services.clock.now();
  const capped =
    config.dailyCap.enabled && storeUsage(services).spent(localDay(now)) >= config.dailyCap.tokens;
  if (capped || failure === 'dailyLimit')
    return { state: 'release', code: 'dailyLimit', nextAt: tomorrow(now) };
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
  const items = services.store.read(q =>
    rows.map(row => {
      const p = payloadOf(row);
      if (!p || !backgroundGate(services, 'summaries', p.accountId).ok) return undefined;
      return itemOf(q, p);
    }),
  );
  const live = items.flatMap((item, i) => (item ? [{ item, i }] : []));
  const { deps, state } = depsOf(services);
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
      outcomes[i] = { state: 'done' };
    } else outcomes[i] = undecided(services, rows[i], config, state.failure);
  });
  commitRecords(services, writes);
  return outcomes;
}
