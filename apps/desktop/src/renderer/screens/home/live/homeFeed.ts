/**
 * Home's records from the engine's `Record/home` feed: one record per conversation, in the `home` block's section
 * order. The feed is read whole into sections, served to the panel a page at a time, and read again when a `Record`
 * change arrives (the state frame names no ids); the difference reaches the panel as added, moved and removed.
 */
import type { PanelAction, PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import type { PanelAnswer } from '../../../shell/panels/wall';

/** One page of `Record/home`. */
export interface HomeFeedPage {
  readonly order: readonly string[];
  readonly records: readonly PanelRecord[];
  readonly next?: string;
}

export interface RecordFix {
  readonly conversationId: string;
  readonly section: string;
  readonly treatment: PanelRecord['treatment'];
}

/** The engine's record calls (`Record/home`, `Record/get`, `Record/correct`); the caller mints the opId. */
export interface RecordCalls {
  home(args: { after?: string; limit: number }): Promise<HomeFeedPage>;
  get(conversationId: string): Promise<PanelRecord | undefined>;
  correct(fix: RecordFix): Promise<unknown>;
}

export type Correction = Extract<PanelAction, { op: 'correct' }>;

export interface SectionPage {
  records: PanelRecord[];
  next?: string;
}

export interface HomeFeed {
  /** The sections in the order Home shows them. */
  order(): Promise<readonly string[]>;
  readSection(section: string, after: string | undefined, limit: number): Promise<SectionPage>;
  record(conversationId: string): Promise<PanelRecord | undefined>;
  correct(correction: Correction): Promise<PanelAnswer>;
  /** A `Record` change arrived: read the feed again; changes that land while it reads are read once more after. */
  changed(): void;
  onChange(listener: (changes: RecordChange[]) => void): () => void;
  /** The `home` order from the last read, or undefined before the first. */
  sections(): readonly string[] | undefined;
  /** The record as the last read had it, without asking the engine (a toast's name). */
  known(conversationId: string): PanelRecord | undefined;
  onSections(listener: (sections: readonly string[]) => void): () => void;
}

interface Snapshot {
  readonly order: readonly string[];
  readonly sections: ReadonlyMap<string, readonly PanelRecord[]>;
  readonly byId: ReadonlyMap<string, PanelRecord>;
}

/** The largest page `Record/home` serves. */
export const FEED_PAGE = 1_000;

function keep(sections: Map<string, PanelRecord[]>, record: PanelRecord): void {
  const list = sections.get(record.section);
  if (list) list.push(record);
  else sections.set(record.section, [record]);
}

export async function readFeed(calls: RecordCalls): Promise<Snapshot> {
  const sections = new Map<string, PanelRecord[]>();
  const byId = new Map<string, PanelRecord>();
  let order: readonly string[] = [];
  let after: string | undefined;
  do {
    const page = await calls.home(
      after === undefined ? { limit: FEED_PAGE } : { after, limit: FEED_PAGE },
    );
    order = page.order;
    for (const record of page.records) {
      if (byId.has(record.conversationId)) continue;
      byId.set(record.conversationId, record);
      keep(sections, record);
    }
    after = page.next;
  } while (after !== undefined);
  return { order, sections, byId };
}

const sameRecord = (a: PanelRecord, b: PanelRecord) => JSON.stringify(a) === JSON.stringify(b);

function changeOf(before: PanelRecord | undefined, record: PanelRecord): RecordChange | null {
  if (!before) return { change: 'added', record };
  if (before.section !== record.section) return { change: 'moved', record, from: before.section };
  return sameRecord(before, record) ? null : { change: 'moved', record };
}

/** What changed between two reads of the feed, as the protocol's record changes. */
export function diffFeed(before: Snapshot, after: Snapshot): RecordChange[] {
  const changes: RecordChange[] = [];
  for (const [id, record] of after.byId) {
    const change = changeOf(before.byId.get(id), record);
    if (change) changes.push(change);
  }
  for (const [conversationId, old] of before.byId) {
    if (!after.byId.has(conversationId))
      changes.push({ change: 'removed', conversationId, section: old.section });
  }
  return changes;
}

/** A page of one section; the cursor is the last conversation's id. A cursor that has gone ends the section. */
export function pageOf(
  list: readonly PanelRecord[],
  after: string | undefined,
  limit: number,
): SectionPage {
  const start = after === undefined ? 0 : list.findIndex(r => r.conversationId === after) + 1;
  if (after !== undefined && start === 0) return { records: [] };
  const records = list.slice(start, start + limit);
  const last = records.at(-1);
  return start + limit < list.length && last ? { records, next: last.conversationId } : { records };
}

function fixOf(correction: Correction, record: PanelRecord): RecordFix {
  return {
    conversationId: correction.conversationId,
    section: correction.section ?? record.section,
    treatment: correction.treatment ?? record.treatment,
  };
}

const refusalOf = (correction: Correction) =>
  correction.section ? 'Couldn’t move it.' : 'Couldn’t change how it’s shown.';

/** How long a run of `Record` changes may go quiet before the feed is read again: one read per E burst, after the
 * frame that shows it. */
export const QUIET_MS = 50;

export function createHomeFeed(calls: RecordCalls, quietMs: number = QUIET_MS): HomeFeed {
  const listeners = new Set<(changes: RecordChange[]) => void>();
  let current: Promise<Snapshot> | null = null;
  let reading = false;
  let again = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let order: readonly string[] | undefined;
  let last: Snapshot | undefined;
  const orderListeners = new Set<(sections: readonly string[]) => void>();

  /** Told only once `current` holds the read, so a section read the new order prompts sees its records. */
  function noteOrder(next: readonly string[]): void {
    const before = order;
    order = next;
    if (!before || before.join('|') !== next.join('|'))
      for (const listener of orderListeners) listener(next);
  }

  /** A failed read is forgotten, so the next section read or `Record` change asks again. */
  function snapshot(): Promise<Snapshot> {
    if (current) return current;
    const read = readFeed(calls).then(done => {
      last = done;
      noteOrder(done.order);
      return done;
    });
    current = read;
    read.catch(() => {
      if (current === read) current = null;
    });
    return read;
  }

  async function reread(): Promise<RecordChange[]> {
    const before = await snapshot();
    const after = await readFeed(calls);
    current = Promise.resolve(after);
    last = after;
    noteOrder(after.order);
    return diffFeed(before, after);
  }

  async function drain(): Promise<void> {
    reading = true;
    try {
      do {
        again = false;
        const changes = await reread();
        if (changes.length) for (const listener of listeners) listener(changes);
      } while (again);
    } catch {
      // The next `Record` change reads again; until then Home keeps what it has.
    } finally {
      reading = false;
    }
  }

  function settle(): void {
    waiting = undefined;
    void drain();
  }

  const feed: HomeFeed = {
    order: async () => (await snapshot()).order,
    async readSection(section, after, limit) {
      return pageOf((await snapshot()).sections.get(section) ?? [], after, limit);
    },
    record: async conversationId => last?.byId.get(conversationId) ?? calls.get(conversationId),
    async correct(correction) {
      const record = (await snapshot()).byId.get(correction.conversationId);
      if (!record) return { ok: false, reason: 'That conversation isn’t here anymore.' };
      try {
        await calls.correct(fixOf(correction, record));
      } catch {
        return { ok: false, reason: refusalOf(correction) };
      }
      feed.changed();
      return { ok: true };
    },
    changed() {
      if (reading) again = true;
      else if (waiting === undefined) waiting = setTimeout(settle, quietMs);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sections: () => order,
    known: conversationId => last?.byId.get(conversationId),
    onSections(listener) {
      orderListeners.add(listener);
      return () => orderListeners.delete(listener);
    },
  };
  return feed;
}
