/**
 * Home's records from the engine's `Record/home` feed: one record per conversation, in the `home` block's section
 * order. The feed is read whole into sections and served to the panel a page at a time. A records change that names
 * conversations reads only those again (`Record/get`, plus a one-record page for the order); one that names an
 * account, or can't say, or comes with a new order, reads the whole feed.
 * The difference reaches the panel as added, moved and removed.
 */
import type { PanelAction, PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import type { RecordsChanged } from '../../../data';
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

export interface HomeFeedStats {
  readonly total: number;
  readonly visible: number;
  readonly unsorted: number;
}

/** True when a record is still on the plain-facts fallback waiting for AI sorting. */
export const isUnsortedRecord = (record: PanelRecord): boolean =>
  record.decidedBy === 'facts' && !record.sure;

export interface HomeFeed {
  /** The sections in the order Home shows them. */
  order(): Promise<readonly string[]>;
  readSection(section: string, after: string | undefined, limit: number): Promise<SectionPage>;
  record(conversationId: string): Promise<PanelRecord | undefined>;
  correct(correction: Correction): Promise<PanelAnswer>;
  /**
   * Records changed: read again the conversations it names, or the whole feed when it names an account, says `all`, or
   * is absent. Changes that land while it reads are read once more after.
   */
  changed(changed?: RecordsChanged): void;
  onChange(listener: (changes: RecordChange[]) => void): () => void;
  /** The `home` order from the last read, or undefined before the first. */
  sections(): readonly string[] | undefined;
  /** The record as the last read had it, without asking the engine (a toast's name). */
  known(conversationId: string): PanelRecord | undefined;
  onSections(listener: (sections: readonly string[]) => void): () => void;
  /** Hide plain-facts unsorted records while AI sorting is actively running over the inbox. */
  setHideUnsorted(hide: boolean, aiAllowedAccounts?: ReadonlySet<string>): void;
  /** Live counts of total, visible and unsorted records in the last snapshot. */
  stats(): HomeFeedStats;
  onStats(listener: (stats: HomeFeedStats) => void): () => void;
}

export interface Snapshot {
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

const sameRecord = (a: PanelRecord, b: PanelRecord) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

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

/** Conversations read again at once with `Record/get`. */
const GET_BATCH = 50;

/** Each conversation's record now, or undefined when it has none. */
async function readRecords(calls: RecordCalls, ids: readonly string[]) {
  const found = new Map<string, PanelRecord | undefined>();
  for (let i = 0; i < ids.length; i += GET_BATCH) {
    const batch = ids.slice(i, i + GET_BATCH);
    const records = await Promise.all(batch.map(id => calls.get(id)));
    batch.forEach((id, j) => found.set(id, records[j]));
  }
  return found;
}

/** Newest first, as `Record/home` orders a section. */
const newer = (a: PanelRecord, b: PanelRecord) =>
  a.headers.date > b.headers.date ||
  (a.headers.date === b.headers.date && a.conversationId.localeCompare(b.conversationId) > 0);

function place(list: PanelRecord[], record: PanelRecord): void {
  const at = list.findIndex(other => newer(record, other));
  if (at === -1) list.push(record);
  else list.splice(at, 0, record);
}

/** Whether a record's due key changed (Needs you sorts by due date, which only `Record/home` computes). */
const dueKey = (r: PanelRecord) => {
  const due = (r as { due?: { date?: string; source?: string } }).due;
  return due ? `${due.date ?? ''}:${due.source ?? ''}` : '';
};

/**
 * The snapshot with these records put in place, or undefined when Home membership or section order may have changed
 * (a conversation not currently in Home — which could be Done/Later mail or a new arrival — a due-date change in
 * `needsYou`, a section `order` doesn't name, or one left empty): then only a whole `Record/home` read can say.
 */
export function applyRecords(
  before: Snapshot,
  found: ReadonlyMap<string, PanelRecord | undefined>,
): Snapshot | undefined {
  const byId = new Map(before.byId);
  const sections = new Map(before.sections);
  const copied = new Set<string>();
  const edit = (section: string) => {
    if (!copied.has(section)) sections.set(section, [...(sections.get(section) ?? [])]);
    copied.add(section);
    return sections.get(section) as PanelRecord[];
  };
  for (const [id, record] of found) {
    const old = byId.get(id);
    if (!old && record) return undefined;
    if (old && record) {
      const sameSpot =
        old.section === record.section &&
        old.headers.date === record.headers.date &&
        dueKey(old) === dueKey(record);
      if (sameSpot) {
        const list = edit(old.section);
        const at = list.findIndex(r => r.conversationId === id);
        if (at !== -1) list[at] = record;
        byId.set(id, record);
        continue;
      }
      if (record.section === 'needsYou') return undefined;
    }
    if (old) {
      const list = edit(old.section);
      list.splice(
        list.findIndex(r => r.conversationId === id),
        1,
      );
      byId.delete(id);
    }
    if (!record) continue;
    if (!before.order.includes(record.section)) return undefined;
    place(edit(record.section), record);
    byId.set(id, record);
  }
  for (const section of copied) if (sections.get(section)!.length === 0) return undefined;
  return { order: before.order, sections, byId };
}

/** What changed for these conversations, as the protocol's record changes. */
function changesFor(
  before: Snapshot,
  found: ReadonlyMap<string, PanelRecord | undefined>,
  isHidden: (record: PanelRecord) => boolean,
): RecordChange[] {
  const changes: RecordChange[] = [];
  for (const [conversationId, raw] of found) {
    const rawOld = before.byId.get(conversationId);
    const old = rawOld && !isHidden(rawOld) ? rawOld : undefined;
    const record = raw && !isHidden(raw) ? raw : undefined;
    const change = record
      ? changeOf(old, record)
      : old && { change: 'removed' as const, conversationId, section: old.section };
    if (change) changes.push(change);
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

function isBackfillUnsorted(
  record: PanelRecord,
  aiAllowedAccounts: ReadonlySet<string> | undefined,
): boolean {
  if (!isUnsortedRecord(record)) return false;
  return aiAllowedAccounts === undefined || aiAllowedAccounts.has(record.accountId);
}

function visibleSnapshot(
  snap: Snapshot,
  hideUnsorted: boolean,
  aiAllowedAccounts: ReadonlySet<string> | undefined,
): Snapshot {
  if (!hideUnsorted) return snap;
  const sections = new Map<string, PanelRecord[]>();
  const byId = new Map<string, PanelRecord>();
  for (const [section, list] of snap.sections) {
    const kept = list.filter(record => !isBackfillUnsorted(record, aiAllowedAccounts));
    sections.set(section, kept);
    for (const record of kept) byId.set(record.conversationId, record);
  }
  return { order: snap.order, sections, byId };
}

function computeStats(
  snap: Snapshot | undefined,
  hideUnsorted: boolean,
  aiAllowedAccounts: ReadonlySet<string> | undefined,
): HomeFeedStats {
  if (!snap) return { total: 0, visible: 0, unsorted: 0 };
  let total = 0;
  let unsorted = 0;
  for (const record of snap.byId.values()) {
    if (record.treatment === 'hidden') continue;
    total += 1;
    if (isBackfillUnsorted(record, aiAllowedAccounts)) unsorted += 1;
  }
  return { total, visible: hideUnsorted ? total - unsorted : total, unsorted };
}

function sameAccountSet(
  a: ReadonlySet<string> | undefined,
  b: ReadonlySet<string> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export function createHomeFeed(calls: RecordCalls, quietMs: number = QUIET_MS): HomeFeed {
  const listeners = new Set<(changes: RecordChange[]) => void>();
  let current: Promise<Snapshot> | null = null;
  let reading = false;
  let wholeAsked = false;
  const asked = new Set<string>();
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let order: readonly string[] | undefined;
  let last: Snapshot | undefined;
  let hideUnsorted = false;
  let aiAllowedAccounts: ReadonlySet<string> | undefined;
  let lastStats: HomeFeedStats = { total: 0, visible: 0, unsorted: 0 };
  const orderListeners = new Set<(sections: readonly string[]) => void>();
  const statsListeners = new Set<(stats: HomeFeedStats) => void>();

  const isHidden = (record: PanelRecord): boolean =>
    hideUnsorted && isBackfillUnsorted(record, aiAllowedAccounts);

  function noteStats(): void {
    const next = computeStats(last, hideUnsorted, aiAllowedAccounts);
    if (
      next.total === lastStats.total &&
      next.visible === lastStats.visible &&
      next.unsorted === lastStats.unsorted
    ) {
      return;
    }
    lastStats = next;
    for (const listener of statsListeners) listener(next);
  }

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
      noteStats();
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
    noteStats();
    return diffFeed(
      visibleSnapshot(before, hideUnsorted, aiAllowedAccounts),
      visibleSnapshot(after, hideUnsorted, aiAllowedAccounts),
    );
  }

  async function refresh(ids: readonly string[]): Promise<RecordChange[]> {
    const before = await snapshot();
    const [found, head] = await Promise.all([readRecords(calls, ids), calls.home({ limit: 1 })]);
    const sameOrder = head.order.join('\n') === before.order.join('\n');
    const after = sameOrder ? applyRecords(before, found) : undefined;
    if (!after) return reread();
    current = Promise.resolve(after);
    last = after;
    noteStats();
    return changesFor(before, found, isHidden);
  }

  function nextRead(): Promise<RecordChange[]> {
    const whole = wholeAsked;
    const ids = [...asked];
    wholeAsked = false;
    asked.clear();
    return whole ? reread() : refresh(ids);
  }

  async function drain(): Promise<void> {
    reading = true;
    try {
      while (wholeAsked || asked.size > 0) {
        const changes = await nextRead();
        if (changes.length) for (const listener of listeners) listener(changes);
      }
    } catch {
      // A failed incremental or full read may have cleared pending ids; the next change recovers with a full reread.
      wholeAsked = true;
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
      const snap = visibleSnapshot(await snapshot(), hideUnsorted, aiAllowedAccounts);
      return pageOf(snap.sections.get(section) ?? [], after, limit);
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
      feed.changed({ conversationIds: [correction.conversationId], accountIds: [] });
      return { ok: true };
    },
    changed(changed) {
      if (!changed || changed.all || changed.accountIds.length > 0) wholeAsked = true;
      else for (const id of changed.conversationIds) asked.add(id);
      if (!reading && waiting === undefined && (wholeAsked || asked.size > 0))
        waiting = setTimeout(settle, quietMs);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sections: () => order,
    known: conversationId => {
      const record = last?.byId.get(conversationId);
      return record && !isHidden(record) ? record : undefined;
    },
    onSections(listener) {
      orderListeners.add(listener);
      return () => orderListeners.delete(listener);
    },
    setHideUnsorted(hide, nextAllowed) {
      if (hide === hideUnsorted && sameAccountSet(nextAllowed, aiAllowedAccounts)) return;
      const before = last ? visibleSnapshot(last, hideUnsorted, aiAllowedAccounts) : undefined;
      hideUnsorted = hide;
      aiAllowedAccounts = nextAllowed;
      noteStats();
      if (!last || !before) return;
      const changes = diffFeed(before, visibleSnapshot(last, hideUnsorted, aiAllowedAccounts));
      if (changes.length > 0) for (const listener of listeners) listener(changes);
    },
    stats: () => lastStats,
    onStats(listener) {
      statsListeners.add(listener);
      return () => statsListeners.delete(listener);
    },
  };
  return feed;
}
