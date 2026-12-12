// Home's rows as fixed-height items (DESIGN.md §5 rule 13): each height follows from the treatment and the density,
// never from measuring the row, so 10,000 conversations scroll by arithmetic.
import { sectionLabel } from './homeSections';
import type { HomeRow, HomeStore } from './homeStore';
import { focusIndex, homeRows } from './homeStore';

/** A brief shows at most this many of its facts; the rest are in the email. */
export const MAX_FACTS = 4;

export interface HomeMetrics {
  readonly row: number;
  readonly header: number;
  /** Extra top separation before every section header after the first (`--group-gap`, DESIGN §4.4). */
  readonly sectionGap?: number;
  readonly briefShort: number;
  readonly fact: number;
  readonly briefEnd: number;
  readonly notice: number;
  /** The focus letter's slot with a summary, and with none coming (it fits the subject instead). */
  readonly letter: number;
  readonly letterFit: number;
}

export type HomeItem =
  | {
      readonly kind: 'header';
      readonly key: string;
      readonly section: string;
      readonly label: string;
      readonly count: number;
      /** True on the first visible section header; subsequent sections carry top `--group-gap` separation. */
      readonly first: boolean;
      /** New mail waiting under hold, shown beside the first label as "2 new". */
      readonly waiting: number;
    }
  | { readonly kind: 'row'; readonly key: string; readonly row: HomeRow; readonly rowIndex: number }
  | {
      readonly kind: 'readError';
      readonly key: string;
      readonly section: string;
      readonly reason: string;
    };

export interface HomeLayout {
  readonly items: readonly HomeItem[];
  readonly offsets: Float64Array;
  readonly total: number;
  /** For each row index, its item index. */
  readonly rowItems: Int32Array;
}

/** The cursor's row drawn as the focus letter: its item, and how much taller the card is than the row. */
export interface LetterSpot {
  readonly item: number;
  readonly extra: number;
}

export function factCount(row: HomeRow): number {
  return Math.min(MAX_FACTS, row.record.facts?.length ?? 0);
}

export function itemHeight(item: HomeItem, metrics: HomeMetrics): number {
  if (item.kind === 'header') return metrics.header + (item.first ? 0 : (metrics.sectionGap ?? 0));
  if (item.kind === 'readError') return metrics.notice;
  if (item.row.record.treatment !== 'brief') return metrics.row;
  return metrics.row + metrics.briefShort + factCount(item.row) * metrics.fact + metrics.briefEnd;
}

/** A brief's card keeps its facts under the summary. */
export function letterHeight(row: HomeRow, metrics: HomeMetrics): number {
  const card = row.record.short ? metrics.letter : metrics.letterFit;
  return row.record.treatment === 'brief' ? card + factCount(row) * metrics.fact : card;
}

/** While rows are picked the bar acts on the pick, so the cursor's row stays a plain row and there is no letter. */
export function letterSpot(
  layout: HomeLayout,
  store: HomeStore,
  metrics: HomeMetrics,
): LetterSpot | null {
  if (store.selected.size > 0) return null;
  const item = layout.rowItems[focusIndex(store)];
  const entry = item === undefined ? undefined : layout.items[item];
  if (entry?.kind !== 'row') return null;
  const base = layout.offsets[item + 1] - layout.offsets[item];
  return { item, extra: letterHeight(entry.row, metrics) - base };
}

export function itemTop(layout: HomeLayout, item: number, spot: LetterSpot | null = null): number {
  const shift = spot && item > spot.item ? spot.extra : 0;
  return layout.offsets[item] + shift;
}

export function layoutTotal(layout: HomeLayout, spot: LetterSpot | null = null): number {
  return layout.total + (spot?.extra ?? 0);
}

function sectionItems(store: HomeStore, rows: readonly HomeRow[]): HomeItem[] {
  const items: HomeItem[] = [];
  let waiting = store.held.size;
  let rowIndex = 0;
  let firstHeader = true;
  for (const name of store.order) {
    let count = 0;
    while (rowIndex + count < rows.length && rows[rowIndex + count].section === name) count += 1;
    const reason = store.readErrors.get(name);
    if (count === 0 && reason === undefined) continue;
    items.push({
      kind: 'header',
      key: `h:${name}`,
      section: name,
      label: sectionLabel(name, store.sectionLabels),
      count,
      first: firstHeader,
      waiting,
    });
    firstHeader = false;
    waiting = 0;
    if (reason !== undefined)
      items.push({ kind: 'readError', key: `e:${name}`, section: name, reason });
    for (let i = 0; i < count; i += 1) {
      const row = rows[rowIndex];
      items.push({ kind: 'row', key: row.record.conversationId, row, rowIndex });
      rowIndex += 1;
    }
  }
  return items;
}

export function buildLayout(store: HomeStore, metrics: HomeMetrics): HomeLayout {
  const rows = homeRows(store);
  const items = sectionItems(store, rows);
  const offsets = new Float64Array(items.length + 1);
  const rowItems = new Int32Array(rows.length);
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.kind === 'row') rowItems[item.rowIndex] = i;
    offsets[i + 1] = offsets[i] + itemHeight(item, metrics);
  }
  return { items, offsets, total: offsets[items.length], rowItems };
}

/** The first item whose bottom is below `y`. */
export function itemAt(layout: HomeLayout, y: number, spot: LetterSpot | null = null): number {
  if (spot) {
    const end = layout.offsets[spot.item + 1] + spot.extra;
    if (y >= end) y -= spot.extra;
    else if (y >= layout.offsets[spot.item]) return spot.item;
  }
  let low = 0;
  let high = layout.items.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (layout.offsets[mid + 1] <= y) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Items in view plus `overscan` either side, as [start, end). */
export function visibleRange(
  layout: HomeLayout,
  top: number,
  height: number,
  overscan: number,
  spot: LetterSpot | null = null,
): [number, number] {
  if (layout.items.length === 0) return [0, 0];
  const start = Math.max(0, itemAt(layout, top, spot) - overscan);
  const end = Math.min(layout.items.length, itemAt(layout, top + height, spot) + 1 + overscan);
  return [start, end];
}

/** The scroll position that brings an item fully into view, or `top` when it already is. */
export function scrollToShow(
  layout: HomeLayout,
  item: number,
  top: number,
  height: number,
  spot: LetterSpot | null = null,
): number {
  const start = itemTop(layout, item, spot);
  const end = itemTop(layout, item + 1, spot);
  const above =
    item > 0 && layout.items[item - 1].kind === 'header' ? itemTop(layout, item - 1, spot) : start;
  if (above < top) return above;
  if (end > top + height) return end - height;
  return top;
}
