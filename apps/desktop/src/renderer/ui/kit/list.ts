import type { Density, KitHandle, ListProps, RowProps } from '@aplos/contract/panels/kit';
import { timing } from '../generated/motion';
import { clear, listen, make, setAttr } from './dom';
import { pressRow, renderRow } from './row';

/** Row heights in rem, the same as --row-roomy, --row and --row-compact in tokens.css (a test holds them equal). */
export const ROW_REM: Readonly<Record<Density, number>> = {
  roomy: 3,
  comfortable: 2.5,
  compact: 2.125,
};

/** Rows drawn beyond each edge of the viewport, so a fast scroll never shows a blank slot. */
const OVERSCAN = 6;

/** Rows drawn before the viewport has a size (a list mounted off-screen, or a test with no layout). */
const UNMEASURED_ROWS = 40;

export interface RowWindow {
  readonly first: number;
  readonly last: number;
}

/** The rows to draw for a scroll position: the visible ones plus the overscan, clamped to the list. */
export function rowWindow(
  count: number,
  rowPx: number,
  scrollTop: number,
  viewportPx: number,
): RowWindow {
  if (count === 0) return { first: 0, last: -1 };
  const visible = viewportPx > 0 ? Math.ceil(viewportPx / rowPx) : UNMEASURED_ROWS;
  const top = Math.floor(Math.max(0, scrollTop) / rowPx);
  const first = Math.max(0, top - OVERSCAN);
  const last = Math.min(count - 1, top + visible + OVERSCAN);
  return { first, last };
}

/** The scrollTop that brings row `index` fully into view, moving as little as it can (navigation is instant). */
export function scrollToShow(
  index: number,
  rowPx: number,
  scrollTop: number,
  viewportPx: number,
): number {
  const top = index * rowPx;
  const bottom = top + rowPx;
  if (viewportPx <= 0 || top < scrollTop) return Math.min(scrollTop, top);
  if (bottom > scrollTop + viewportPx) return bottom - viewportPx;
  return scrollTop;
}

function rootFontPx(doc: Document): number {
  const view = doc.defaultView;
  const size = view?.getComputedStyle
    ? Number.parseFloat(view.getComputedStyle(doc.documentElement).fontSize)
    : NaN;
  return Number.isFinite(size) && size > 0 ? size : 16;
}

function clampFocus(index: number, count: number): number {
  if (count === 0) return -1;
  return Math.max(0, Math.min(count - 1, Math.trunc(index)));
}

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

/**
 * A virtualised list of fixed-height rows (DESIGN 5 rule 14, 6.3). Only the rows near the viewport are in the DOM; a
 * row's place is its index times the density's height, so the list never measures and never shifts under the hand.
 * The cursor is one shared layer that slides between rows on a copy of the position, never the model: the focus
 * (aria-activedescendant, aria-selected) changes in the same call, and a key repeat or a pointer press jumps it.
 * The list binds no keys; the panel reads its keys from the core and calls update({ focusIndex }).
 */
export function createList<T>(doc: Document, initial: ListProps<T>): KitHandle<ListProps<T>> {
  let props = initial;
  let lastFocusAt = Number.NEGATIVE_INFINITY;
  let slots = new Map<string, HTMLElement>();
  let rowProps = new Map<string, { index: number; row: RowProps }>();

  const element = make(doc, 'div', 'kit-list');
  const header = make(doc, 'div', 'kit-list__label');
  const headerText = make(doc, 'span', 'kit-list__label-text');
  const headerCount = make(doc, 'span', 'kit-list__count');
  header.append(headerText, headerCount);
  const viewport = make(doc, 'div', 'kit-list__viewport');
  viewport.setAttribute('role', 'listbox');
  viewport.tabIndex = 0;
  const track = make(doc, 'div', 'kit-list__track');
  const cursor = make(doc, 'div', 'kit-list__cursor');
  cursor.setAttribute('aria-hidden', 'true');
  track.appendChild(cursor);
  viewport.appendChild(track);
  element.append(header, viewport);

  function rowPx(): number {
    return ROW_REM[props.density] * rootFontPx(doc);
  }

  function renderHeader(): void {
    header.hidden = !props.label;
    headerText.textContent = props.label ?? '';
    headerCount.textContent = String(props.items.length);
    if (props.label) viewport.setAttribute('aria-label', props.label);
    else viewport.removeAttribute('aria-label');
  }

  function shownIndices(focus: number): number[] {
    const { first, last } = rowWindow(
      props.items.length,
      rowPx(),
      viewport.scrollTop,
      viewport.clientHeight,
    );
    const indices: number[] = [];
    if (focus >= 0 && focus < first) indices.push(focus);
    for (let index = first; index <= last; index += 1) indices.push(index);
    if (focus > last) indices.push(focus);
    return indices;
  }

  // The focused row stays mounted when scrolled away, so aria-activedescendant always names a live option; rows keep
  // index order in the DOM so a screen reader's browse order matches the screen.
  function renderRows(focus: number): void {
    const next = new Map<string, HTMLElement>();
    rowProps = new Map();
    let before: Node = cursor;
    for (const index of shownIndices(focus)) {
      const item = props.items[index] as T;
      const key = props.key(item);
      const row = { ...props.row(item), focused: index === focus };
      const slot = slots.get(key) ?? make(doc, 'div', 'kit-row');
      renderRow(doc, slot, row, { density: props.density, inList: true });
      slot.style.setProperty('--kit-index', String(index));
      slot.setAttribute('aria-posinset', String(index + 1));
      slot.setAttribute('aria-setsize', String(props.items.length));
      slot.setAttribute('data-key', key);
      if (before.nextSibling !== slot) track.insertBefore(slot, before.nextSibling);
      before = slot;
      next.set(key, slot);
      rowProps.set(key, { index, row });
    }
    for (const [key, slot] of slots) if (!next.has(key)) slot.remove();
    slots = next;
  }

  function renderCursor(focus: number, rapid: boolean): void {
    cursor.hidden = focus < 0;
    cursor.style.setProperty('--kit-index', String(Math.max(0, focus)));
    setAttr(cursor, 'data-rapid', rapid);
    const focused = focus < 0 ? undefined : props.items[focus];
    setAttr(
      viewport,
      'aria-activedescendant',
      focused === undefined ? undefined : props.row(focused).id,
    );
  }

  function render(rapid: boolean): void {
    const focus = clampFocus(props.focusIndex, props.items.length);
    element.setAttribute('data-density', props.density);
    track.style.setProperty('--kit-count', String(props.items.length));
    renderHeader();
    if (focus >= 0)
      viewport.scrollTop = scrollToShow(focus, rowPx(), viewport.scrollTop, viewport.clientHeight);
    renderRows(focus);
    renderCursor(focus, rapid);
  }

  function slotOf(target: EventTarget | null): string | null {
    let node = target as (Node & { getAttribute?: (name: string) => string | null }) | null;
    while (node && node !== track) {
      const key = node.getAttribute?.('data-key');
      if (key) return key;
      node = node.parentNode as typeof node;
    }
    return null;
  }

  const unlisten = [
    listen(viewport, 'scroll', () => renderRows(clampFocus(props.focusIndex, props.items.length))),
    listen<MouseEvent>(track, 'click', event => {
      const key = slotOf(event.target);
      const hit = key === null ? undefined : rowProps.get(key);
      if (!hit) return;
      if (hit.index !== clampFocus(props.focusIndex, props.items.length)) {
        props = { ...props, focusIndex: hit.index };
        lastFocusAt = now();
        render(true);
        props.onFocusChange?.(hit.index);
      }
      pressRow(hit.row, event.target);
    }),
  ];

  render(true);
  return {
    element,
    update(next) {
      const focusMoved = next.focusIndex !== undefined && next.focusIndex !== props.focusIndex;
      const at = now();
      const rapid = focusMoved && at - lastFocusAt < timing.rapidGap;
      if (focusMoved) lastFocusAt = at;
      props = { ...props, ...next };
      render(rapid || !focusMoved);
    },
    destroy() {
      for (const off of unlisten) off();
      clear(track);
      slots.clear();
      element.remove();
    },
  };
}
