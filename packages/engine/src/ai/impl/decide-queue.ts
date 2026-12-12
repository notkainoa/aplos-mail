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
import {
  decideMany,
  DEFAULT_DECIDER_CONFIG,
  extractItemFacts,
  MAX_HTML_CHARS,
  sureJobOf,
} from '../decider';
import { capOpen } from '../decider/budget';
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
import { lastOfKind } from './kind-memory';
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

/** The decider's models from Settings → AI's Sorting: on its default, the DECISIONS.md pair; else that model for both. */
export function models(model: ModelRef): { decisions: ModelRef; thinking: ModelRef } {
  const { decisions } = DEFAULT_DECIDER_CONFIG;
  if (model.provider === decisions.provider && model.model === decisions.model)
    return {
      decisions: DEFAULT_DECIDER_CONFIG.decisions,
      thinking: DEFAULT_DECIDER_CONFIG.thinking,
    };
  return { decisions: model, thinking: model };
}

/** The config when background AI may read mail and the provider has a key; undefined means the facts stand. */
export function deciderConfig(services: EngineServices): DeciderConfig | undefined {
  const gate = backgroundGate(services, 'sorting');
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
 * False means no runnable job can decide it now, so a rule waiting on it must fall back to the fixed fields.
 */
export function queueDecide(
  services: EngineServices,
  accountId: string,
  remoteThreadId: string,
): boolean {
  if (!deciderConfig(services) || !backgroundGate(services, 'sorting', accountId).ok) return false;
  return enqueueDecide(services, accountId, remoteThreadId);
}

const CATCH_UP_LIMIT = 100;

/**
 * The `ai:backfill` half: mail stored before the runner loaded, or before AI was switched on, gets the same job.
 * Bounded to the newest plain-facts records on AI-allowed accounts; the singleton key makes a re-run a no-op.
 */
export function catchUpDecides(services: EngineServices): void {
  if (!deciderConfig(services)) return;
  const rows = services.store.read(q =>
    q.all<{ account_id: string; remote_id: string }>(
      `SELECT t.account_id, t.remote_id FROM thread_record r JOIN threads t ON t.id = r.thread_id
      JOIN accounts a ON a.id = t.account_id AND a.ai_allowed = 1
      WHERE r.decided_by = 'facts' AND NOT EXISTS (SELECT 1 FROM jobs j
        WHERE j.key = 'decide:' || t.account_id || ':' || t.remote_id || ':' || r.decided_from)
      ORDER BY t.last_date DESC LIMIT ?`,
      CATCH_UP_LIMIT,
    ),
  );
  for (const r of rows)
    if (backgroundGate(services, 'sorting', r.account_id).ok)
      enqueueDecide(services, r.account_id, r.remote_id);
}

function isRunnableNow(row: Pick<JobRow, 'state' | 'next_at'>, now: number): boolean {
  if (row.state === 'running') return true;
  return row.state === 'queued' && (row.next_at === null || row.next_at <= now);
}

function enqueueDecide(
  services: EngineServices,
  accountId: string,
  remoteThreadId: string,
): boolean {
  const stored = services.store.read(q => storedRecord(q, accountId, remoteThreadId));
  if (stored?.decided_by !== 'facts') return false;
  const key = `decide:${accountId}:${remoteThreadId}:${stored.decided_from}`;
  const now = services.clock.now();
  const existing = services.store.read(q =>
    q.get<Pick<JobRow, 'state' | 'next_at'>>('SELECT state, next_at FROM jobs WHERE key = ?', key),
  );
  if (existing) return isRunnableNow(existing, now);
  const row = enqueue(
    services,
    `ai-decide-${stored.thread_id}-${hexId(services.randomBytes, 'q')}`,
    {
      kind: 'decide',
      key,
      priority: DECIDE_PRIORITY,
      nextAt: now,
      payload: { accountId, remoteThreadId, decidedFrom: stored.decided_from },
    },
  );
  return isRunnableNow(row, now);
}

/** `decisionInput` reads through a commit's statements; a plain reader answers the same two calls. */
function readerRun(q: StoreReader) {
  const q2 = (sql: string) => ({
    get: (...params: SqlValue[]) => q.get(sql, ...params),
    all: (...params: SqlValue[]) => q.all(sql, ...params),
  });
  return { q: q2 } as unknown as CommitRun;
}

const withoutHtml = (email: DeciderEmail): DeciderEmail => ({
  remoteId: email.remoteId,
  text: email.text,
});

function emailsOf(
  q: StoreReader,
  accountId: string,
  threadId: number,
  seenUpTo: string | null,
  decidedFrom: string,
):
  | { emails: DeciderEmail[]; effectiveSeenUpTo: string | null; hasAttachments: boolean }
  | undefined {
  const rows = q.all<{ remote_id: string; snippet: string | null; flags: number }>(
    `SELECT remote_id, snippet, flags FROM messages WHERE thread_id = ? AND (flags & ${FLAG.draft}) = 0
    ORDER BY internal_date, id`,
    threadId,
  );
  const at = rows.findIndex(m => m.remote_id === decidedFrom);
  if (at < 0) return undefined;
  const upTo = rows.slice(0, at + 1);
  const seenIdx = seenUpTo ? rows.findIndex(m => m.remote_id === seenUpTo) : -1;
  // When seenUpTo points to a later message (e.g. a sent reply after decidedFrom), clamp it to the last earlier message
  // so downstream unseen-only filtering never treats already-seen earlier messages as unseen.
  const effectiveSeenUpTo = seenIdx > at ? (at > 0 ? upTo[at - 1]!.remote_id : null) : seenUpTo;
  const emails = upTo.map((m, idx) => {
    // Messages at or before seenUpTo (other than decidedFrom) are never read for HTML or extracted.
    if (idx <= seenIdx && idx < at) {
      return { remoteId: m.remote_id, text: '' };
    }
    const body = readBody(q, accountId, m.remote_id);
    const boundedHtml = body?.html ? body.html.slice(0, MAX_HTML_CHARS) : undefined;
    const text = body?.text?.trim()
      ? body.text
      : boundedHtml
        ? plain(boundedHtml)
        : (m.snippet ?? '');
    return boundedHtml
      ? { remoteId: m.remote_id, text, html: boundedHtml }
      : { remoteId: m.remote_id, text };
  });
  return { emails, effectiveSeenUpTo, hasAttachments: (rows[at]!.flags & FLAG.attach) !== 0 };
}

/** Pre-extracts structured facts while bounded HTML is in scope, then drops raw HTML immediately. */
function finalizeItem(draft: DeciderItem): DeciderItem {
  const extracted = extractItemFacts(draft);
  return {
    ...draft,
    newest: withoutHtml(draft.newest),
    earlier: draft.earlier?.map(withoutHtml),
    extracted,
  };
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
  const loaded = emailsOf(q, p.accountId, stored.thread_id, stored.seen_upto, p.decidedFrom);
  if (!loaded) return undefined;
  const { emails, effectiveSeenUpTo, hasAttachments } = loaded;
  const at = emails.length - 1;
  const facts = conversationFacts(q, stored.thread_id, p.decidedFrom);
  const selfSent = Boolean(decision.input.message.flags.fromMe);
  const known = {
    pinned: sureJobOf(decision.input, emails[at].text, selfSent),
    person: !selfSent && fromPerson(decision.input),
  };
  return finalizeItem({
    ...blocksPart(blocks, facts, known, now),
    accountId: p.accountId,
    remoteThreadId: p.remoteThreadId,
    newest: emails[at],
    input: decision.input,
    earlier: emails.slice(0, at),
    seenUpTo: effectiveSeenUpTo,
    kindDecision: selfSent
      ? undefined
      : lastOfKind(q, p.accountId, decision.input, stored.thread_id),
    current: { decidedBy: 'facts' },
    hasAttachments,
    selfSent,
  });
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
  return [...run.accounts].every(a => backgroundGate(services, 'sorting', a).ok);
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
            { feature: 'sorting', model, lane: 'background' },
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
  const loaded = emailsOf(q, accountId, stored.thread_id, stored.seen_upto, stored.decided_from);
  if (!loaded) return undefined;
  const { emails, effectiveSeenUpTo, hasAttachments } = loaded;
  const at = emails.length - 1;
  return finalizeItem({
    accountId,
    remoteThreadId,
    newest: emails[at],
    input: decision.input,
    earlier: emails.slice(0, at),
    seenUpTo: effectiveSeenUpTo,
    hasAttachments,
    selfSent: Boolean(decision.input.message.flags.fromMe),
  });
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
      if (!backgroundGate(services, 'sorting', accountId).ok) return undefined;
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

/** Decided by a model, or by the kind's last sure decision (a copy of your correction is a `kind` write). */
const decided = (w: RecordWrite | undefined) => w !== undefined && w.decidedBy !== 'facts';

function commitRecords(services: EngineServices, writes: RecordWrite[]) {
  if (!writes.length) return;
  services.store.commit({
    opId: `ai-decided-${services.clock.now()}-${hexId(services.randomBytes, 'd')}`,
    origin: 'system',
    writes,
  });
}

const PREFETCH_CONCURRENCY = 4;
/** Conversations decided and committed per chunk so Home populates progressively during backfill. */
const RUN_CHUNK = 8;

function logDecideFailure(
  services: EngineServices,
  row: JobRow,
  config: DeciderConfig,
  code: string | undefined,
  outcome: DecideOutcome,
) {
  try {
    services.log.event('ai.job.failed', {
      job: String(row.id),
      feature: 'sorting',
      provider: config.decisions.provider,
      model: config.decisions.model,
      attempt: row.attempts + 1,
      ...('nextAt' in outcome && outcome.nextAt !== undefined
        ? { nextInMs: Math.max(0, outcome.nextAt - services.clock.now()) }
        : {}),
      error: {
        class: outcome.state === 'dead' ? 'permanent' : 'transient',
        provider: 'ai',
        method: 'chat',
        reason: code ? `ai.${code}` : 'ai.failed',
      },
    });
  } catch {
    /* a logless host keeps the pass moving */
  }
}

function hasActiveAccount(services: EngineServices, accountId: string): boolean {
  try {
    return Boolean(services.accounts?.status?.(accountId));
  } catch {
    return false;
  }
}

/** Finds threads queued to decide whose newest message has no stored body yet and whose account has an active sync actor. */
function missingBodiesOf(
  services: EngineServices,
  config: DeciderConfig,
  payloads: readonly (DecidePayload | undefined)[],
): { accountId: string; remoteThreadId: string; remoteCount: number | null }[] {
  if (!services.accounts?.openThread) return [];
  if (!capOpen(config.dailyCap, storeUsage(services), services.clock.now())) return [];
  return services.store.read(q => {
    const out: { accountId: string; remoteThreadId: string; remoteCount: number | null }[] = [];
    const seen = new Set<string>();
    for (const p of payloads) {
      if (!p || !backgroundGate(services, 'sorting', p.accountId).ok) continue;
      if (!hasActiveAccount(services, p.accountId)) continue;
      const key = `${p.accountId}:${p.remoteThreadId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const stored = storedRecord(q, p.accountId, p.remoteThreadId);
      if (stored?.decided_by !== 'facts' || stored.decided_from !== p.decidedFrom) continue;
      if (readBody(q, p.accountId, p.decidedFrom) !== undefined) continue;
      const thread = q.get<{ remote_count: number | null }>(
        'SELECT remote_count FROM threads WHERE id = ?',
        stored.thread_id,
      );
      out.push({
        accountId: p.accountId,
        remoteThreadId: p.remoteThreadId,
        remoteCount: thread?.remote_count ?? null,
      });
    }
    return out;
  });
}

/** Best-effort body prefetch for threads queued to decide so the model sees full text and verified links instead of snippets. */
async function prefetchMissingBodies(
  services: EngineServices,
  missing: readonly { accountId: string; remoteThreadId: string; remoteCount: number | null }[],
): Promise<void> {
  for (let i = 0; i < missing.length; i += PREFETCH_CONCURRENCY) {
    const chunk = missing.slice(i, i + PREFETCH_CONCURRENCY);
    await Promise.all(
      chunk.map(async t => {
        try {
          await services.accounts.openThread(t.accountId, t.remoteThreadId, {
            ...(t.remoteCount !== null ? { knownCount: t.remoteCount } : {}),
            lane: 'prefetch',
          });
        } catch {
          // Best-effort prefetch: offline, rate-limited, or providerless test rigs fall back to snippets.
        }
      }),
    );
  }
}

/** Runs every claimed `decide` row in one `decideMany`; one outcome per row, in order. */
export async function runDecides(
  services: EngineServices,
  rows: readonly JobRow[],
): Promise<DecideOutcome[]> {
  const config = deciderConfig(services);
  if (!config) return rows.map(() => ({ state: 'skipped' }));
  const payloads = rows.map(payloadOf);
  const missing = missingBodiesOf(services, config, payloads);
  if (missing.length > 0) await prefetchMissingBodies(services, missing);
  const blocks = await decideBlocks(services);
  const now = services.clock.now();
  const items = services.store.read(q =>
    payloads.map(p => {
      if (!p || !backgroundGate(services, 'sorting', p.accountId).ok) return undefined;
      return itemOf(q, p, blocks, now);
    }),
  );
  const live = items.flatMap((item, i) => (item ? [{ item, i }] : []));
  const outcomes: DecideOutcome[] = rows.map(() => ({ state: 'skipped' }));
  let stopped: CallState | undefined;
  for (let offset = 0; offset < live.length; offset += RUN_CHUNK) {
    const slice = live.slice(offset, offset + RUN_CHUNK);
    if (stopped) {
      for (const { i } of slice) outcomes[i] = undecided(services, rows[i], config, stopped);
      continue;
    }
    const accounts = new Set(slice.map(l => l.item.accountId));
    const { deps, state } = depsOf(services, { config, accounts });
    const results = await decideMany(
      slice.map(l => l.item),
      config,
      deps,
    );
    const writes: RecordWrite[] = [];
    let loggedFailure = false;
    slice.forEach(({ item, i }, k) => {
      const write = results[k];
      if (write && decided(write)) {
        writes.push({ ...write, whileFactsFrom: item.newest.remoteId });
        outcomes[i] = { state: 'done', wrote: true };
      } else {
        const outcome = undecided(services, rows[i], config, state);
        outcomes[i] = outcome;
        if (!loggedFailure && (outcome.state === 'failed' || outcome.state === 'dead')) {
          loggedFailure = true;
          logDecideFailure(services, rows[i], config, state.failure, outcome);
        }
      }
    });
    commitRecords(services, writes);
    if (state.failure && STOPS.has(state.failure)) {
      stopped = { failure: state.failure, retryAfterMs: state.retryAfterMs };
    }
  }
  return outcomes;
}
