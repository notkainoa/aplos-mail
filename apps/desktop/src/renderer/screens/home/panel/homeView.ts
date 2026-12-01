// Home's DOM inside the frame: one scroller, a track as tall as every row, and only the rows in view (DESIGN.md §5
// rule 13). Rows are positioned with transform; nothing animates layout. The core draws toasts and Undo above the frame.
// Each row is the Paper kit's row (its Retry included); a brief hangs its short version and facts under it.
import type { KitHandle, PaperKit, RowProps } from '@aplos/contract/panels/kit';
import type { PanelRecord, PanelTheme } from '@aplos/contract/panels/protocol';
import { themeTokensFrom } from '../../../ui/kit';
import {
  buildLayout,
  factCount,
  scrollToShow,
  visibleRange,
  type HomeItem,
  type HomeLayout,
  type HomeMetrics,
} from './homeLayout';
import type { HomePanel, HomeView, HomeViewState } from './homePanel';
import { focusIndex } from './homeStore';

const OVERSCAN = 8;

export interface HomeDom extends HomeView {
  attach(panel: HomePanel): void;
}

interface Painted {
  readonly el: HTMLElement;
  sig: string;
  item: HomeItem;
  /** The kit row inside a row's slot, and whether it last drew the cursor. */
  readonly row?: KitHandle<RowProps>;
  focused?: boolean;
  readonly destroy?: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/** Today's mail shows its time, older mail its day. */
export function rowDate(date: number, now: number): string {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return date >= day.getTime() ? timeFormat.format(date) : dayFormat.format(date);
}

function senderName(record: PanelRecord): string {
  return record.headers.from.name ?? record.headers.from.address ?? '';
}

/** Line: the sentence instead of the email. Brief and full: the subject, and full adds the short version muted. */
function rowProps(
  record: PanelRecord,
  error: string | undefined,
  panel: HomePanel | null,
): RowProps {
  const id = record.conversationId;
  const line = record.treatment === 'line' && record.short;
  const muted = record.treatment === 'full' ? record.short : undefined;
  return {
    id: `hp-${id}`,
    primary: senderName(record),
    secondary: line ? record.short : record.headers.subject,
    ...(muted ? { muted } : {}),
    meta: rowDate(record.headers.date, Date.now()),
    unread: record.headers.unread,
    ...(error === undefined ? {} : { error: { reason: error, onRetry: () => panel?.retry(id) } }),
    onOpen: () => panel?.open(id),
  };
}

function briefBody(record: PanelRecord, count: number): HTMLElement[] {
  const parts: HTMLElement[] = [el('p', 'hp-brief__short', record.short ?? record.headers.subject)];
  if (count === 0) return parts;
  const facts = el('dl', 'hp-brief__facts');
  for (const fact of (record.facts ?? []).slice(0, count)) {
    const pair = el('div', 'hp-brief__fact');
    pair.append(el('dt', 'hp-brief__name', fact.name), el('dd', 'hp-brief__value', fact.value));
    facts.append(pair);
  }
  parts.push(facts);
  return parts;
}

/** What a screen reader hears after the row's own text: Unread (the kit shows it in weight only) and a brief's facts. */
function described(record: PanelRecord, item: Extract<HomeItem, { kind: 'row' }>): HTMLElement {
  const node = el('div', 'hp-row__more');
  node.id = `hp-d-${record.conversationId}`;
  if (record.headers.unread) node.append(el('span', 'hp-row__unread', 'Unread'));
  if (record.treatment === 'brief') node.append(...briefBody(record, factCount(item.row)));
  return node;
}

function rowSlot(
  kit: PaperKit,
  item: Extract<HomeItem, { kind: 'row' }>,
  state: HomeViewState,
  panel: HomePanel | null,
): Painted {
  const { record } = item.row;
  const slot = el('div', 'hp-row');
  slot.dataset.treatment = record.treatment;
  const error = state.store.errors.get(record.conversationId);
  const row = kit.row(rowProps(record, error, panel));
  const more = described(record, item);
  row.element.setAttribute('aria-describedby', more.id);
  more.addEventListener('click', () => panel?.open(record.conversationId));
  slot.append(row.element, more);
  return { el: slot, sig: '', item, row, destroy: () => row.destroy() };
}

function headerNode(item: Extract<HomeItem, { kind: 'header' }>): HTMLElement {
  const node = el('div', 'hp-header');
  node.setAttribute('role', 'presentation');
  node.append(
    el('span', 'hp-header__label', item.label),
    el('span', 'hp-header__count', String(item.count)),
  );
  return node;
}

function readErrorSlot(
  kit: PaperKit,
  item: Extract<HomeItem, { kind: 'readError' }>,
  panel: HomePanel | null,
): Painted {
  const node = el('div', 'hp-notice');
  node.setAttribute('role', 'presentation');
  node.append(el('span', 'hp-notice__text', item.reason));
  const button = kit.button({
    label: 'Retry',
    keyHint: { keys: ['Space'] },
    onPress: () => panel?.retrySection(item.section),
  });
  node.append(button.element);
  return { el: node, sig: '', item, destroy: () => button.destroy() };
}

function signature(item: HomeItem, state: HomeViewState): string {
  if (item.kind !== 'row') return item.kind;
  const id = item.row.record.conversationId;
  return `${state.store.errors.get(id) ?? ''}`;
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
}

/** Measures the CSS row heights once per density, so the CSS tokens stay the only source of sizes. */
function measure(root: HTMLElement): HomeMetrics {
  const probe = el('div', 'hp-probe');
  const names = ['row', 'header', 'briefShort', 'fact', 'briefEnd', 'notice'] as const;
  for (const name of names) probe.append(el('div', `hp-probe__${kebab(name)}`));
  root.append(probe);
  const sizes = names.map(
    (_, i) => (probe.children[i] as HTMLElement).getBoundingClientRect().height,
  );
  probe.remove();
  return {
    row: sizes[0],
    header: sizes[1],
    briefShort: sizes[2],
    fact: sizes[3],
    briefEnd: sizes[4],
    notice: sizes[5],
  };
}

/** Builds Home's DOM in `root` and returns the view the panel drives. */
export function createHomeDom(root: HTMLElement, kit: PaperKit): HomeDom {
  root.classList.add('hp');
  const scroller = el('div', 'hp-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'listbox');
  scroller.setAttribute('aria-label', 'Home');
  scroller.setAttribute('aria-multiselectable', 'true');
  const track = el('div', 'hp-track');
  scroller.append(track);
  const status = el('p', 'hp-status');
  status.setAttribute('role', 'status');
  const why = el('p', 'hp-why');
  why.setAttribute('aria-live', 'polite');
  root.append(scroller, status, why);

  const painted = new Map<string, Painted>();
  let panel: HomePanel | null = null;
  let last: HomeViewState | null = null;
  let layout: HomeLayout | null = null;
  let layoutVersion = -1;
  let metrics: HomeMetrics | null = null;
  let metricsDensity = '';
  let frame = 0;

  function layoutFor(state: HomeViewState): HomeLayout {
    if (metricsDensity !== state.density || !metrics) {
      root.dataset.density = state.density;
      metrics = measure(root);
      metricsDensity = state.density;
      layoutVersion = -1;
    }
    if (!layout || layoutVersion !== state.store.version) {
      layout = buildLayout(state.store, metrics);
      layoutVersion = state.store.version;
      track.style.height = `${layout.total}px`;
    }
    return layout;
  }

  function paintRows(state: HomeViewState, current: HomeLayout): void {
    const [start, end] = visibleRange(current, scroller.scrollTop, scroller.clientHeight, OVERSCAN);
    const keep = new Set<string>();
    const focused = current.rowItems[focusIndex(state.store)] ?? -1;
    for (let i = start; i < end; i += 1) {
      const item = current.items[i];
      keep.add(item.key);
      const node = place(item, state);
      node.style.transform = `translateY(${current.offsets[i]}px)`;
      if (item.kind === 'row') paintRow(painted.get(item.key)!, i === focused, state, current);
    }
    for (const [key, entry] of painted) {
      if (keep.has(key)) continue;
      entry.destroy?.();
      entry.el.remove();
      painted.delete(key);
    }
    const focusedItem = current.items[focused];
    if (focusedItem?.kind === 'row')
      scroller.setAttribute('aria-activedescendant', `hp-${focusedItem.key}`);
    else scroller.removeAttribute('aria-activedescendant');
  }

  /** The kit draws the cursor and density; Home adds the selection (X) and the row's place in all of Home. */
  function paintRow(
    entry: Painted,
    focused: boolean,
    state: HomeViewState,
    current: HomeLayout,
  ): void {
    const row = entry.row;
    if (!row || entry.item.kind !== 'row') return;
    if (entry.focused !== focused) row.update({ focused });
    entry.focused = focused;
    const selected = state.store.selected.has(entry.item.row.record.conversationId);
    entry.el.dataset.selected = String(selected);
    row.element.setAttribute('data-density', state.density);
    row.element.setAttribute('aria-selected', String(selected));
    row.element.setAttribute('aria-setsize', String(current.rowItems.length));
    row.element.setAttribute('aria-posinset', String(entry.item.rowIndex + 1));
  }

  function place(item: HomeItem, state: HomeViewState): HTMLElement {
    const sig = signature(item, state);
    const entry = painted.get(item.key);
    const same =
      entry &&
      entry.sig === sig &&
      (item.kind !== 'row' ||
        (entry.item.kind === 'row' && entry.item.row.record === item.row.record));
    if (entry && same) {
      entry.item = item;
      return entry.el;
    }
    const next =
      item.kind === 'row'
        ? rowSlot(kit, item, state, panel)
        : item.kind === 'header'
          ? { el: headerNode(item), sig, item }
          : readErrorSlot(kit, item, panel);
    next.sig = sig;
    entry?.destroy?.();
    if (entry) entry.el.replaceWith(next.el);
    else track.append(next.el);
    painted.set(item.key, next);
    return next.el;
  }

  function paintStatus(state: HomeViewState, current: HomeLayout): void {
    const empty = state.phase === 'ready' && current.items.length === 0;
    root.dataset.state = empty ? 'empty' : state.phase === 'ready' ? 'ready' : 'loading';
    if (empty)
      status.textContent =
        state.handled > 0
          ? `You handled ${state.handled} ${state.handled === 1 ? 'email' : 'emails'}.`
          : 'Nothing to do right now.';
    else status.textContent = state.phase !== 'ready' && state.showLoading ? 'Loading Home…' : '';
    why.textContent = state.why?.text ?? '';
    why.hidden = state.why === null;
  }

  function paint(state: HomeViewState): void {
    const current = layoutFor(state);
    if (state.reveal) {
      const item = current.rowItems[focusIndex(state.store)];
      if (item !== undefined)
        scroller.scrollTop = scrollToShow(current, item, scroller.scrollTop, scroller.clientHeight);
    }
    paintRows(state, current);
    paintStatus(state, current);
  }

  function repaintSoon(): void {
    if (frame !== 0 || !last) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (last) paint({ ...last, reveal: false });
    });
  }

  scroller.addEventListener('scroll', repaintSoon);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(repaintSoon).observe(scroller);

  return {
    render(state) {
      last = state;
      paint(state);
    },
    applyTheme(theme: PanelTheme) {
      kit.applyTheme(themeTokensFrom(theme));
    },
    attach(next) {
      panel = next;
    },
  };
}
