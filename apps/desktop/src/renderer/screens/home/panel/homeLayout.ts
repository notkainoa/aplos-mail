// Home's rows as fixed-height items (DESIGN.md §5 rule 13): each height follows from the treatment and the density,
// never from measuring the row, so 10,000 conversations scroll by arithmetic.
import { HOME_SECTIONS, sectionLabel } from './homeSections';
import type { HomeRow, HomeStore } from './homeStore';
import { homeRows } from './homeStore';

/** A brief shows at most this many of its facts; the rest are in the email. */
export const MAX_FACTS = 4;

export interface HomeMetrics {
  readonly row: number;
  readonly header: number;
  readonly briefShort: number;
  readonly fact: number;
  readonly briefEnd: number;
  readonly notice: number;
}

export type HomeItem =
  | {
      readonly kind: 'header';
      readonly key: string;
      readonly section: string;
      readonly label: string;
      readonly count: number;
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

export function factCount(row: HomeRow): number {
  return Math.min(MAX_FACTS, row.record.facts?.length ?? 0);
}

export function itemHeight(item: HomeItem, metrics: HomeMetrics): number {
  if (item.kind === 'header') return metrics.header;
  if (item.kind === 'readError') return metrics.notice;
  if (item.row.record.treatment !== 'brief') return metrics.row;
  return metrics.row + metrics.briefShort + factCount(item.row) * metrics.fact + metrics.briefEnd;
}

function sectionItems(store: HomeStore, rows: readonly HomeRow[]): HomeItem[] {
  const items: HomeItem[] = [];
  let rowIndex = 0;
  for (const { name } of HOME_SECTIONS) {
    let count = 0;
    while (rowIndex + count < rows.length && rows[rowIndex + count].section === name) count += 1;
    const reason = store.readErrors.get(name);
    if (count === 0 && reason === undefined) continue;
    items.push({
      kind: 'header',
      key: `h:${name}`,
      section: name,
      label: sectionLabel(name),
      count,
    });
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
export function itemAt(layout: HomeLayout, y: number): number {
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
): [number, number] {
  if (layout.items.length === 0) return [0, 0];
  const start = Math.max(0, itemAt(layout, top) - overscan);
  const end = Math.min(layout.items.length, itemAt(layout, top + height) + 1 + overscan);
  return [start, end];
}

/** The scroll position that brings an item fully into view, or `top` when it already is. */
export function scrollToShow(
  layout: HomeLayout,
  item: number,
  top: number,
  height: number,
): number {
  const start = layout.offsets[item];
  const end = layout.offsets[item + 1];
  const above =
    item > 0 && layout.items[item - 1].kind === 'header' ? layout.offsets[item - 1] : start;
  if (above < top) return above;
  if (end > top + height) return end - height;
  return top;
}
