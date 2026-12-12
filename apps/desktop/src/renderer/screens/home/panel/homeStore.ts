// Home's own copy of what it may see: the records of its sections in home order, the cursor, the selection and each row's error.
// Every change here is local and immediate; the panel proposes it to the core afterwards (RETHINK.md Part 1 item 8).
import type { PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import { DEFAULT_ORDER } from './homeSections';

export interface HomeRow {
  readonly record: PanelRecord;
  readonly section: string;
}

/** A row the panel took out. It keeps its place, unseen, until the core confirms, so a refusal puts it back exactly. */
export interface TakenRow {
  readonly record: PanelRecord;
  readonly section: string;
}

export interface HomeStore {
  /** Home order: the core's, or the four defaults until it sends one. */
  order: readonly string[];
  /** Core-supplied display label overrides (for example, `needsYou: 'Inbox'` when AI sorting is off). */
  sectionLabels: Readonly<Record<string, string>>;
  readonly sections: Map<string, PanelRecord[]>;
  readonly loaded: Set<string>;
  readonly readErrors: Map<string, string>;
  readonly selected: Set<string>;
  readonly errors: Map<string, string>;
  /** Rows taken out and waiting for the core; they stay in `sections` but are not shown. */
  readonly taken: Set<string>;
  /** New mail waiting under hold (DESIGN.md §5 rule 6), by conversation; it lands once hold lets go. */
  readonly held: Map<string, RecordChange & { change: 'added' }>;
  focusId: string | null;
  anchorId: string | null;
  /** Bumped on every change to the rows, so the layout knows when to rebuild. */
  version: number;
  cachedRows: { version: number; rows: HomeRow[] } | null;
}

export function createHomeStore(): HomeStore {
  return {
    order: DEFAULT_ORDER,
    sectionLabels: {},
    sections: new Map(DEFAULT_ORDER.map(name => [name, []])),
    loaded: new Set(),
    readErrors: new Map(),
    selected: new Set(),
    errors: new Map(),
    taken: new Set(),
    held: new Map(),
    focusId: null,
    anchorId: null,
    version: 0,
    cachedRows: null,
  };
}

function shows(store: HomeStore, record: PanelRecord): boolean {
  return record.treatment !== 'hidden' && store.sections.has(record.section);
}

export function setSectionLabels(store: HomeStore, labels: Readonly<Record<string, string>>): void {
  store.sectionLabels = { ...labels };
  changed(store);
}

/** The core's home order. Returns the sections that are new, to be read; a section that left takes its rows along. */
export function setOrder(store: HomeStore, order: readonly string[]): string[] {
  const fresh = order.filter(name => !store.sections.has(name));
  for (const [name, records] of [...store.sections]) {
    if (order.includes(name)) continue;
    for (const { conversationId } of records) {
      store.selected.delete(conversationId);
      store.errors.delete(conversationId);
    }
    store.sections.delete(name);
    store.loaded.delete(name);
    store.readErrors.delete(name);
  }
  for (const name of fresh) store.sections.set(name, []);
  store.order = [...order];
  changed(store);
  if (!findRecord(store, store.focusId ?? '')) store.focusId = null;
  if (store.focusId === null) focusAt(store, 0);
  return fresh;
}

function changed(store: HomeStore): void {
  store.version += 1;
}

/** Every row in home order: sections first, then the order the core gave. */
export function homeRows(store: HomeStore): HomeRow[] {
  if (store.cachedRows?.version === store.version) return store.cachedRows.rows;
  const rows: HomeRow[] = [];
  for (const name of store.order) {
    for (const record of store.sections.get(name) ?? []) {
      if (!store.taken.has(record.conversationId)) rows.push({ record, section: name });
    }
  }
  store.cachedRows = { version: store.version, rows };
  return rows;
}

export function isLoaded(store: HomeStore): boolean {
  return store.order.every(name => store.loaded.has(name));
}

export function focusIndex(store: HomeStore): number {
  const rows = homeRows(store);
  if (rows.length === 0) return -1;
  const index = rows.findIndex(row => row.record.conversationId === store.focusId);
  return index < 0 ? 0 : index;
}

export function focusedRow(store: HomeStore): HomeRow | null {
  return homeRows(store)[focusIndex(store)] ?? null;
}

function focusAt(store: HomeStore, index: number): void {
  const rows = homeRows(store);
  const clamped = Math.max(0, Math.min(rows.length - 1, index));
  store.focusId = rows[clamped]?.record.conversationId ?? null;
}

/** A page of a section arrived; the first page replaces what was there. */
export function receivePage(
  store: HomeStore,
  section: string,
  records: readonly PanelRecord[],
  first: boolean,
): void {
  const list = store.sections.get(section);
  if (!list) return;
  if (first) list.length = 0;
  for (const record of records) {
    if (shows(store, record) && record.section === section) list.push(record);
  }
  changed(store);
  if (store.focusId === null) focusAt(store, 0);
}

export function finishSection(store: HomeStore, section: string): void {
  store.loaded.add(section);
  store.readErrors.delete(section);
  changed(store);
}

export function refuseSection(store: HomeStore, section: string, reason: string): void {
  store.loaded.add(section);
  store.readErrors.set(section, reason);
  changed(store);
}

export function retrySection(store: HomeStore, section: string): void {
  store.loaded.delete(section);
  store.readErrors.delete(section);
  changed(store);
}

export function moveFocus(store: HomeStore, delta: number): void {
  focusAt(store, focusIndex(store) + delta);
}

export function setFocus(store: HomeStore, conversationId: string): void {
  store.focusId = conversationId;
}

/** Tab / ⇧Tab: the first row of the next or previous section that has rows. */
export function jumpSection(store: HomeStore, delta: 1 | -1): void {
  const current = Math.max(0, store.order.indexOf(focusedRow(store)?.section ?? ''));
  for (let i = current + delta; i >= 0 && i < store.order.length; i += delta) {
    const list = store.sections.get(store.order[i]) ?? [];
    const first = list.find(record => !store.taken.has(record.conversationId));
    if (first) {
      store.focusId = first.conversationId;
      return;
    }
  }
}

function locate(
  store: HomeStore,
  conversationId: string,
): { section: string; index: number } | null {
  for (const [section, list] of store.sections) {
    const index = list.findIndex(record => record.conversationId === conversationId);
    if (index >= 0) return { section, index };
  }
  return null;
}

export function findRecord(store: HomeStore, conversationId: string): PanelRecord | null {
  const place = locate(store, conversationId);
  return place ? (store.sections.get(place.section)?.[place.index] ?? null) : null;
}

/** Takes rows out at once; the cursor lands on the row that took the focused one's place. */
export function takeRows(store: HomeStore, ids: readonly string[]): TakenRow[] {
  const gone = new Set(ids);
  const next = nextKept(homeRows(store), focusIndex(store), gone);
  const taken: TakenRow[] = [];
  for (const id of ids) {
    const place = locate(store, id);
    if (!place || store.taken.has(id)) continue;
    const record = store.sections.get(place.section)![place.index];
    taken.push({ record, section: place.section });
    store.taken.add(id);
    store.selected.delete(id);
    store.errors.delete(id);
  }
  if (taken.length === 0) return taken;
  changed(store);
  if (gone.has(store.focusId ?? '')) store.focusId = next;
  return taken;
}

function nextKept(
  rows: readonly HomeRow[],
  from: number,
  gone: ReadonlySet<string>,
): string | null {
  const kept = (row: HomeRow) => !gone.has(row.record.conversationId);
  const below = rows.slice(from).find(kept);
  const above = rows.slice(0, from).reverse().find(kept);
  return (below ?? above)?.record.conversationId ?? null;
}

/** The core confirmed: the taken rows leave for good. They were already unseen, so the rows and layout stand. */
export function dropTaken(store: HomeStore, taken: readonly TakenRow[]): void {
  for (const row of taken) {
    const id = row.record.conversationId;
    if (!store.taken.delete(id)) continue;
    const place = locate(store, id);
    if (place) store.sections.get(place.section)!.splice(place.index, 1);
  }
}

/** A refusal: the rows show again where they were, the cursor returns to the first, and each shows the reason. */
export function putBack(store: HomeStore, taken: readonly TakenRow[], reason: string): void {
  const back = taken.filter(row => store.taken.delete(row.record.conversationId));
  for (const row of back) store.errors.set(row.record.conversationId, reason);
  changed(store);
  if (back[0]) store.focusId = back[0].record.conversationId;
}

/** Where a record stands in its section, or -1. */
export function indexInSection(store: HomeStore, conversationId: string): number {
  return locate(store, conversationId)?.index ?? -1;
}

/** Puts a record back at `index` of its own section (a refused lane step). */
export function restoreRecord(store: HomeStore, record: PanelRecord, index: number): void {
  const place = locate(store, record.conversationId);
  if (place) store.sections.get(place.section)!.splice(place.index, 1);
  const list = store.sections.get(record.section);
  if (list && shows(store, record))
    list.splice(Math.min(Math.max(index, 0), list.length), 0, record);
  changed(store);
}

/** Replaces a record where it stands (read state), or moves it to the top of another section (a lane step). */
export function replaceRecord(store: HomeStore, record: PanelRecord): void {
  const place = locate(store, record.conversationId);
  if (place && place.section === record.section && shows(store, record)) {
    store.sections.get(place.section)![place.index] = record;
    changed(store);
    return;
  }
  if (place) store.sections.get(place.section)!.splice(place.index, 1);
  if (shows(store, record)) store.sections.get(record.section)!.unshift(record);
  changed(store);
}

function insertByDate(list: PanelRecord[], record: PanelRecord): void {
  const index = list.findIndex(other => other.headers.date < record.headers.date);
  list.splice(index < 0 ? list.length : index, 0, record);
}

/**
 * What the core says changed elsewhere (another window, a sync, an Undo). The cursor stays on its conversation.
 * False when nothing on screen changed.
 */
export function applyChange(store: HomeStore, change: RecordChange): boolean {
  if (change.change === 'removed') {
    const unseen = store.taken.delete(change.conversationId);
    const place = locate(store, change.conversationId);
    if (!place) return false;
    // Our own Done coming back: the row was already out of sight, so the rows and layout stand.
    if (unseen) {
      store.sections.get(place.section)!.splice(place.index, 1);
      return false;
    }
    if (store.focusId === change.conversationId) moveFocusOff(store);
    store.sections.get(place.section)!.splice(place.index, 1);
    store.selected.delete(change.conversationId);
    changed(store);
    return true;
  }
  store.taken.delete(change.record.conversationId);
  const place = locate(store, change.record.conversationId);
  if (place) store.sections.get(place.section)!.splice(place.index, 1);
  if (shows(store, change.record))
    insertByDate(store.sections.get(change.record.section)!, change.record);
  else if (store.focusId === change.record.conversationId) store.focusId = null;
  changed(store);
  if (store.focusId === null) focusAt(store, 0);
  return true;
}

function moveFocusOff(store: HomeStore): void {
  const rows = homeRows(store);
  const index = focusIndex(store);
  const next = rows[index + 1] ?? rows[index - 1];
  store.focusId = next?.record.conversationId ?? null;
}

export function toggleSelected(store: HomeStore): void {
  const id = store.focusId;
  if (!id) return;
  if (store.selected.has(id)) store.selected.delete(id);
  else store.selected.add(id);
  store.anchorId = id;
}

/** ⇧X: everything from the last row X touched to the cursor. */
export function selectRange(store: HomeStore): void {
  const rows = homeRows(store);
  const to = focusIndex(store);
  if (to < 0) return;
  const anchor = rows.findIndex(row => row.record.conversationId === store.anchorId);
  const from = anchor < 0 ? to : anchor;
  for (let i = Math.min(from, to); i <= Math.max(from, to); i += 1) {
    store.selected.add(rows[i].record.conversationId);
  }
}

export function selectAll(store: HomeStore): void {
  for (const row of homeRows(store)) store.selected.add(row.record.conversationId);
}

export function clearSelection(store: HomeStore): void {
  store.selected.clear();
  store.anchorId = null;
}

/** What an action applies to: the selection when there is one, otherwise the cursor's row. */
export function targets(store: HomeStore): string[] {
  if (store.selected.size > 0) {
    return homeRows(store)
      .map(row => row.record.conversationId)
      .filter(id => store.selected.has(id));
  }
  return store.focusId ? [store.focusId] : [];
}

/** Whether a change is about mail that is already waiting under hold. */
export function isHeld(store: HomeStore, change: RecordChange): boolean {
  const id = change.change === 'removed' ? change.conversationId : change.record.conversationId;
  return store.held.has(id);
}

/** Keeps a change for later: new mail waits, and a later change to waiting mail updates what will land. */
export function holdChange(store: HomeStore, change: RecordChange): void {
  if (change.change === 'removed') store.held.delete(change.conversationId);
  else store.held.set(change.record.conversationId, { change: 'added', record: change.record });
  changed(store);
}

/** Hold let go: the waiting mail lands. Returns whether anything did. */
export function releaseHeld(store: HomeStore): boolean {
  if (store.held.size === 0) return false;
  const waiting = [...store.held.values()];
  store.held.clear();
  for (const change of waiting) applyChange(store, change);
  changed(store);
  return true;
}
