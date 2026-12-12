/**
 * The sidebar's record data (RETHINK Part 2):
 * - Sidebar counts (`useRecordCounts`) read `Record/home({ limit: 1, accountId? })` in one indexed query — never
 *   paginating the whole mailbox on every `Record` change burst.
 * - The sidebar record views (`Newsletters`, `Receipts and records`, `Everything else`) lazily paginate their own
 *   section with `Record/home({ scope: 'all', section, accountId? })` only while mounted, so filed, Done and Later
 *   mail stays visible and searchable.
 * Both share a generation-guarded reader so unsubscribe/resubscribe during an in-flight read never overlaps two
 * `drain()` loops, never publishes stale data and never clears `reading` early.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import { api, dataClient, subscribeRecords } from './index';

/** Arguments passed to `Record/home`. */
export interface RecordHomeArgs {
  readonly after?: string;
  readonly limit: number;
  readonly scope?: 'home' | 'all';
  readonly section?: string;
  readonly accountId?: string;
}

/** The sidebar's record counts: active Home records in Needs you, and unread visible records in Everything else. */
export interface RecordCounts {
  readonly needsYou: number;
  readonly everythingElse: number;
}

/** One page of `Record/home`. */
export interface RecordPage {
  readonly records: readonly PanelRecord[];
  readonly next?: string;
  readonly counts?: RecordCounts;
}

/** What the stores read through: `api.record.home` and `subscribeRecordsAndAccounts` in the app, fakes in a test. */
export interface RecordCalls {
  home(args: RecordHomeArgs): Promise<RecordPage>;
  subscribe(listener: () => void): () => void;
}

export interface RecordSnapshot {
  /** 'loading' until the first read answers; 'failed' when it threw and nothing was read before. */
  readonly status: 'loading' | 'ready' | 'failed';
  readonly records: readonly PanelRecord[];
}

export interface RecordStore {
  get(): RecordSnapshot;
  subscribe(listener: () => void): () => void;
}

export interface RecordCountsStore {
  get(): RecordCounts;
  subscribe(listener: () => void): () => void;
}

/** Records per `Record/home` read: small enough that a page with long facts stays under the window port's 256 KB. */
export const RECORD_PAGE = 200;

/** How long a run of `Record` changes may go quiet before the store reads again. */
export const RECORD_QUIET_MS = 50;

const LOADING: RecordSnapshot = { status: 'loading', records: [] };
const ZERO_COUNTS: RecordCounts = { needsYou: 0, everythingElse: 0 };

/** Fixed query parameters applied to every page of a `readAllRecords` run. */
export type RecordQuery = Omit<RecordHomeArgs, 'after' | 'limit'>;

/** Every record matching `query`, page after page; a conversation seen twice keeps its first place. */
export async function readAllRecords(
  calls: Pick<RecordCalls, 'home'>,
  query: RecordQuery = {},
  aborted?: () => boolean,
): Promise<PanelRecord[]> {
  const seen = new Set<string>();
  const out: PanelRecord[] = [];
  let after: string | undefined;
  do {
    if (aborted?.()) return out;
    const args: RecordHomeArgs = {
      ...query,
      limit: RECORD_PAGE,
      ...(after === undefined ? {} : { after }),
    };
    const page = await calls.home(args);
    if (aborted?.()) return out;
    for (const record of page.records) {
      if (seen.has(record.conversationId)) continue;
      seen.add(record.conversationId);
      out.push(record);
    }
    after = page.next;
  } while (after !== undefined);
  return out;
}

interface ReactiveStoreOptions<T> {
  readonly initial: T;
  readonly quietMs: number;
  readonly subscribe: RecordCalls['subscribe'];
  readonly load: (aborted: () => boolean) => Promise<T>;
  readonly onError?: (current: T) => T | undefined;
  readonly retryOnSub?: (current: T) => boolean;
}

/**
 * Shared generation-guarded reactive store: reads on the first listener, coalesces change bursts with `quietMs`,
 * and stops on the last listener. Unsubscribing and resubscribing during an in-flight read bumps `generation` so the
 * stale response is dropped, `drain()` loops once for the new generation without overlapping, and `reading` stays true
 * until the single loop finishes.
 */
function createReactiveStore<T>(options: ReactiveStoreOptions<T>) {
  const listeners = new Set<() => void>();
  let snapshot = options.initial;
  let generation = 0;
  let reading = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;

  function publish(next: T): void {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function schedule(immediate: boolean): void {
    if (!stop) return;
    if (reading) {
      again = true;
      return;
    }
    clearTimeout(timer);
    if (immediate) void drain();
    else timer = setTimeout(() => void drain(), options.quietMs);
  }

  async function drain(): Promise<void> {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      while (stop) {
        again = false;
        const gen = generation;
        const aborted = () => gen !== generation || stop === undefined;
        try {
          const next = await options.load(aborted);
          if (!aborted()) publish(next);
        } catch {
          if (!aborted() && options.onError) {
            const fallback = options.onError(snapshot);
            if (fallback !== undefined) publish(fallback);
          }
        }
        if (!again) break;
      }
    } finally {
      reading = false;
    }
  }

  function start(): void {
    generation += 1;
    stop = options.subscribe(() => schedule(false));
    schedule(true);
  }

  function end(): void {
    generation += 1;
    stop?.();
    stop = undefined;
    clearTimeout(timer);
    timer = undefined;
    again = false;
  }

  return {
    get: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      else if (options.retryOnSub?.(snapshot)) schedule(false);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) end();
      };
    },
  };
}

/** Reads matching records on the first listener, reads again once per quiet burst on changes, stops with the last. */
export function createRecordStore(
  calls: RecordCalls,
  quietMs: number = RECORD_QUIET_MS,
  query: RecordQuery = {},
): RecordStore {
  return createReactiveStore<RecordSnapshot>({
    initial: LOADING,
    quietMs,
    subscribe: calls.subscribe,
    load: async aborted => ({
      status: 'ready',
      records: await readAllRecords(calls, query, aborted),
    }),
    onError: current =>
      current.status === 'loading' ? { status: 'failed', records: [] } : undefined,
    retryOnSub: current => current.status === 'failed',
  });
}

/**
 * Reads sidebar badge counts with a single `Record/home({ limit: 1, accountId? })` query per quiet burst,
 * never paginating through the whole mailbox.
 */
export function createRecordCountsStore(
  calls: RecordCalls,
  accountId?: string,
  quietMs: number = RECORD_QUIET_MS,
): RecordCountsStore {
  return createReactiveStore<RecordCounts>({
    initial: ZERO_COUNTS,
    quietMs,
    subscribe: calls.subscribe,
    load: async () => {
      const page = await calls.home(
        accountId === undefined ? { limit: 1 } : { limit: 1, accountId },
      );
      return page.counts ?? recordCounts(page.records, accountId);
    },
  });
}

const inScope = (record: PanelRecord, accountId?: string) =>
  accountId === undefined || record.accountId === accountId;

/** One section's records in the scope, newest first. */
export function sectionRecords(
  records: readonly PanelRecord[],
  section: string,
  accountId?: string,
): PanelRecord[] {
  return records
    .filter(record => record.section === section && inScope(record, accountId))
    .sort((a, b) => b.headers.date - a.headers.date);
}

/** Fallback counts derived from a list of records when `page.counts` is absent (for synthetic test doubles). */
export function recordCounts(records: readonly PanelRecord[], accountId?: string): RecordCounts {
  let needsYou = 0;
  let everythingElse = 0;
  for (const record of records) {
    if (!inScope(record, accountId)) continue;
    if (record.section === 'needsYou' && record.treatment !== 'hidden') needsYou += 1;
    if (record.section === 'everythingElse' && record.headers.unread) everythingElse += 1;
  }
  return { needsYou, everythingElse };
}

/** `Record` changes, and `Account` ones: removing an account deletes its records without naming `Record`. */
export function subscribeRecordsAndAccounts(listener: () => void): () => void {
  const stopRecords = subscribeRecords(listener);
  const stopAccounts = dataClient()?.subscribe(frame => {
    if (frame.frame === 'state' && 'Account' in frame.types) listener();
  });
  return () => {
    stopRecords();
    stopAccounts?.();
  };
}

const appCalls: RecordCalls = {
  home: args => api.record.home(args),
  subscribe: subscribeRecordsAndAccounts,
};

let shared: RecordStore | undefined;
const sectionStores = new Map<string, RecordStore>();
const countsStores = new Map<string, RecordCountsStore>();

/** The app's shared full record store over `api.record.home`, made on first use. */
export function recordStore(): RecordStore {
  return (shared ??= createRecordStore(appCalls));
}

/** A lazily-subscribed store for one sidebar record section (`scope: 'all'`, including filed/Done/Later mail). */
export function sectionRecordStore(section: string, accountId?: string): RecordStore {
  const key = `${section}\0${accountId ?? ''}`;
  let store = sectionStores.get(key);
  if (!store) {
    store = createRecordStore(appCalls, RECORD_QUIET_MS, {
      scope: 'all',
      section,
      ...(accountId === undefined ? {} : { accountId }),
    });
    sectionStores.set(key, store);
  }
  return store;
}

/** A lightweight `limit: 1` counts store for the sidebar badges in one account scope (or All accounts). */
export function recordCountsStore(accountId?: string): RecordCountsStore {
  const key = accountId ?? '';
  let store = countsStores.get(key);
  if (!store) {
    store = createRecordCountsStore(appCalls, accountId);
    countsStores.set(key, store);
  }
  return store;
}

function useRecordSnapshot(store: RecordStore): RecordSnapshot {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** A section's records for the sidebar views, newest first, in the scope; `store` is for tests. */
export function useSectionRecords(
  section: string,
  accountId?: string,
  store?: RecordStore,
): RecordSnapshot {
  const resolved = store ?? sectionRecordStore(section, accountId);
  const snapshot = useRecordSnapshot(resolved);
  return useMemo(
    () => ({
      status: snapshot.status,
      records: sectionRecords(snapshot.records, section, accountId),
    }),
    [snapshot, section, accountId],
  );
}

/** The sidebar's Needs you and Everything else counts in the scope; `store` is for tests. */
export function useRecordCounts(accountId?: string, store?: RecordCountsStore): RecordCounts {
  const resolved = store ?? recordCountsStore(accountId);
  return useSyncExternalStore(resolved.subscribe, resolved.get, resolved.get);
}
