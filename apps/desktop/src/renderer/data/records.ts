/**
 * The sidebar's record views (RETHINK Part 2): every conversation's record read whole from `Record/home`, kept current
 * by `subscribeRecords`, and filtered per section. Newsletters, Receipts and records and Everything else list a section
 * from it; the sidebar counts Needs you from it. One shared read serves every reader; a burst of `Record` changes reads
 * once.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import { api, dataClient, subscribeRecords } from './index';

/** One page of `Record/home`. */
export interface RecordPage {
  readonly records: readonly PanelRecord[];
  readonly next?: string;
}

/** What the store reads through: `api.record.home` and `subscribeRecords` in the app, fakes in a test. */
export interface RecordCalls {
  home(args: { after?: string; limit: number }): Promise<RecordPage>;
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

/** The largest page `Record/home` serves. */
/** Records per `Record/home` read: small enough that a page with long facts stays under the window port's 256 KB. */
export const RECORD_PAGE = 200;

/** How long a run of `Record` changes may go quiet before the records are read again. */
export const RECORD_QUIET_MS = 50;

const LOADING: RecordSnapshot = { status: 'loading', records: [] };

/** Every record, page after page; a conversation seen twice keeps its first place. */
export async function readAllRecords(calls: Pick<RecordCalls, 'home'>): Promise<PanelRecord[]> {
  const seen = new Set<string>();
  const out: PanelRecord[] = [];
  let after: string | undefined;
  do {
    const page = await calls.home(
      after === undefined ? { limit: RECORD_PAGE } : { after, limit: RECORD_PAGE },
    );
    for (const record of page.records) {
      if (seen.has(record.conversationId)) continue;
      seen.add(record.conversationId);
      out.push(record);
    }
    after = page.next;
  } while (after !== undefined);
  return out;
}

/** Reads on the first listener, reads again (once per quiet burst) on each `Record` change, stops with the last. */
export function createRecordStore(
  calls: RecordCalls,
  quietMs: number = RECORD_QUIET_MS,
): RecordStore {
  const listeners = new Set<() => void>();
  let snapshot = LOADING;
  let reading = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;

  function publish(next: RecordSnapshot): void {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  async function readOnce(): Promise<void> {
    try {
      publish({ status: 'ready', records: await readAllRecords(calls) });
    } catch {
      // The next `Record` change reads again; until then the views keep what they have.
      if (snapshot.status === 'loading') publish({ status: 'failed', records: [] });
    }
  }

  async function drain(): Promise<void> {
    reading = true;
    do {
      again = false;
      await readOnce();
    } while (again && stop);
    reading = false;
  }

  function changed(): void {
    if (reading) {
      again = true;
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => void drain(), quietMs);
  }

  function start(): void {
    stop = calls.subscribe(changed);
    void drain();
  }

  function end(): void {
    stop?.();
    stop = undefined;
    clearTimeout(timer);
  }

  return {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      // A view opened again after a failed read (its Try again) asks once more.
      if (listeners.size === 1) start();
      else if (snapshot.status === 'failed') changed();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) end();
      };
    },
  };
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

/** The sidebar's record counts: Needs you as Home shows it (hidden records never reach Home), Everything else unread. */
export interface RecordCounts {
  readonly needsYou: number;
  readonly everythingElse: number;
}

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

let shared: RecordStore | undefined;

/** The app's one store over `api.record.home` and `subscribeRecords`, made on first use. */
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

export function recordStore(): RecordStore {
  return (shared ??= createRecordStore({
    home: args => api.record.home(args),
    subscribe: subscribeRecordsAndAccounts,
  }));
}

function useRecordSnapshot(store: RecordStore): RecordSnapshot {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** A section's records for the sidebar views, newest first, in the scope; `store` is for tests. */
export function useSectionRecords(
  section: string,
  accountId?: string,
  store: RecordStore = recordStore(),
): RecordSnapshot {
  const snapshot = useRecordSnapshot(store);
  return useMemo(
    () => ({
      status: snapshot.status,
      records: sectionRecords(snapshot.records, section, accountId),
    }),
    [snapshot, section, accountId],
  );
}

/** The sidebar's Needs you and Everything else counts in the scope; `store` is for tests. */
export function useRecordCounts(
  accountId?: string,
  store: RecordStore = recordStore(),
): RecordCounts {
  const snapshot = useRecordSnapshot(store);
  return useMemo(() => recordCounts(snapshot.records, accountId), [snapshot, accountId]);
}
