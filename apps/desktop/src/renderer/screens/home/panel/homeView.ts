// Home's DOM inside the frame: one scroller, a track as tall as every row, and only the rows in view (DESIGN.md §5
// rule 13). Rows are positioned with transform; nothing animates layout. The core draws toasts and Undo above the frame.
// Each row is the Paper kit's row (its Retry included); a brief hangs its short version and facts under it.
import type { KitHandle, PaperKit, RowProps } from '@aplos/contract/panels/kit';
import type { PanelRecord, PanelTheme } from '@aplos/contract/panels/protocol';
import { themeTokensFrom } from '../../../ui/kit';
import {
  buildLayout,
  factCount,
  itemTop,
  layoutTotal,
  letterSpot,
  scrollToShow,
  visibleRange,
  type HomeItem,
  type HomeLayout,
  type HomeMetrics,
  type LetterSpot,
} from './homeLayout';
import type { HomePanel, HomeView, HomeViewState } from './homePanel';
import { suggestedActionFor } from './homeSections';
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
  /** Drawn as the focus letter rather than a row. */
  readonly letter?: boolean;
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

function factList(record: PanelRecord, count: number): HTMLElement {
  const facts = el('dl', 'hp-brief__facts');
  for (const fact of (record.facts ?? []).slice(0, count)) {
    const pair = el('div', 'hp-brief__fact');
    pair.append(el('dt', 'hp-brief__name', fact.name), el('dd', 'hp-brief__value', fact.value));
    facts.append(pair);
  }
  return facts;
}

function briefBody(record: PanelRecord, count: number): HTMLElement[] {
  const parts: HTMLElement[] = [el('p', 'hp-brief__short', record.short ?? record.headers.subject)];
  if (count > 0) parts.push(factList(record, count));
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

function letterMeta(record: PanelRecord): HTMLElement {
  const meta = el('div', 'hp-letter__meta');
  const sender = el('span', 'hp-letter__sender', senderName(record));
  sender.dir = 'auto';
  const date = el('time', 'hp-letter__date', rowDate(record.headers.date, Date.now()));
  date.dateTime = new Date(record.headers.date).toISOString();
  meta.append(sender, date);
  if (record.headers.unread) meta.append(el('span', 'hp-row__unread', 'Unread'));
  return meta;
}

/** The summary in Aplos's voice, cut at two lines; with no summary coming (no AI), the subject alone, in SF. */
function letterText(record: PanelRecord): HTMLElement {
  if (record.short) return el('p', 'hp-letter__summary', record.short);
  return el('p', 'hp-letter__subject', record.headers.subject);
}

function letterError(
  kit: PaperKit,
  reason: string,
  retry: () => void,
): { node: HTMLElement; destroy: () => void } {
  const node = el('div', 'hp-letter__error');
  const button = kit.button({
    label: 'Retry',
    variant: 'quiet',
    keyHint: { keys: ['Space'] },
    onPress: retry,
  });
  node.append(el('span', 'hp-letter__reason', reason), button.element);
  return { node, destroy: () => button.destroy() };
}

/** Attaches the primary inline keycap to a focus letter text button so Later / Done show their key at rest. */
function attachInlineKeycap(
  kit: PaperKit,
  buttonEl: HTMLElement,
  chords: readonly string[],
): (() => void) | null {
  if (chords.length === 0) return null;
  const hint = kit.keyHint({ keys: [chords[0]] });
  hint.element.classList.add('hp-letter__key');
  hint.element.setAttribute('aria-hidden', 'true');
  buttonEl.append(hint.element);
  return () => hint.destroy();
}

/** The focus letter's action row (DESIGN.md §7.2): suggested primary button (Space), Later (←) and Done (→). */
function letterActions(
  kit: PaperKit,
  record: PanelRecord,
  state: HomeViewState,
  panel: HomePanel | null,
): { node: HTMLElement; destroy: () => void } {
  const id = record.conversationId;
  const suggestion = suggestedActionFor(record);
  const node = el('div', 'hp-letter__actions');
  if (suggestion.isDone) node.dataset.primary = 'done';
  const cleanups: (() => void)[] = [];
  const primaryKeys = state.hints.suggested.length > 0 ? [state.hints.suggested[0]] : ['Space'];
  const suggest = kit.button({
    label: suggestion.label,
    variant: 'primary',
    keyHint: { keys: primaryKeys },
    onPress: () => panel?.act('mail.suggested', id),
  });
  cleanups.push(() => suggest.destroy());
  const suggestWrap = el('span', 'hp-letter__suggest');
  suggestWrap.append(suggest.element);
  const later = kit.button({
    label: 'Later',
    keyHint: { keys: state.hints.later },
    onPress: () => panel?.act('mail.later', id),
  });
  cleanups.push(() => later.destroy());
  const laterCap = attachInlineKeycap(kit, later.element, state.hints.later);
  if (laterCap) cleanups.push(laterCap);
  if (suggestion.isDone) {
    node.append(later.element, suggestWrap);
  } else {
    const done = kit.button({
      label: 'Done',
      keyHint: { keys: state.hints.done },
      onPress: () => panel?.act('mail.done', id),
    });
    cleanups.push(() => done.destroy());
    const doneCap = attachInlineKeycap(kit, done.element, state.hints.done);
    if (doneCap) cleanups.push(doneCap);
    node.append(suggestWrap, later.element, done.element);
  }
  return {
    node,
    destroy: () => {
      for (const cleanup of cleanups) cleanup();
    },
  };
}

/** The focus letter (DESIGN.md §7.2): the cursor's row as a card of fixed height per density. */
function letterSlot(
  kit: PaperKit,
  item: Extract<HomeItem, { kind: 'row' }>,
  state: HomeViewState,
  panel: HomePanel | null,
): Painted {
  const { record } = item.row;
  const id = record.conversationId;
  const slot = el('div', 'hp-row hp-letter-slot');
  slot.dataset.treatment = record.treatment;
  if (!record.short) slot.dataset.fit = 'content';
  const facts = record.treatment === 'brief' ? factCount(item.row) : 0;
  slot.style.setProperty('--hp-facts', String(facts));
  const card = el('div', 'hp-letter');
  card.id = `hp-${id}`;
  card.setAttribute('role', 'option');
  card.setAttribute('aria-selected', 'true');
  card.append(letterMeta(record), letterText(record));
  if (facts > 0) card.append(factList(record, facts));
  const error = state.store.errors.get(id);
  const failure = error === undefined ? null : letterError(kit, error, () => panel?.retry(id));
  if (failure) {
    card.dataset.state = 'refused';
    card.append(failure.node);
  }
  const actions = letterActions(kit, record, state, panel);
  card.append(actions.node);
  card.addEventListener('click', event => {
    if (!(event.target as Element).closest('button')) panel?.open(id);
  });
  slot.append(card);
  const destroy = () => {
    actions.destroy();
    failure?.destroy();
  };
  return { el: slot, sig: '', item, letter: true, destroy };
}

function headerNode(item: Extract<HomeItem, { kind: 'header' }>): HTMLElement {
  const node = el('div', 'hp-header');
  node.dataset.first = String(item.first);
  node.setAttribute('role', 'presentation');
  node.append(
    el('span', 'hp-header__label', item.label),
    el('span', 'hp-header__count', String(item.count)),
  );
  if (item.waiting > 0) {
    const waiting = el('span', 'hp-header__new', `${item.waiting} new`);
    waiting.setAttribute('role', 'status');
    node.append(waiting);
  }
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

function signature(item: HomeItem, state: HomeViewState, letter: boolean): string {
  if (item.kind === 'header')
    return `header|${item.first}|${item.label}|${item.count}|${item.waiting}`;
  if (item.kind !== 'row') return item.kind;
  const id = item.row.record.conversationId;
  const action = letter ? `|${suggestedActionFor(item.row.record).kind}` : '';
  const hints = letter
    ? `|${state.hints.suggested.join(' ')}|${state.hints.later.join(' ')}|${state.hints.done.join(' ')}`
    : '';
  return `${letter ? 'letter' : 'row'}|${state.store.errors.get(id) ?? ''}${action}${hints}`;
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
}

/** Measures the CSS row heights once per density, so the CSS tokens stay the only source of sizes. */
function measure(root: HTMLElement): HomeMetrics {
  const probe = el('div', 'hp-probe');
  const names = [
    'row',
    'header',
    'sectionGap',
    'briefShort',
    'fact',
    'briefEnd',
    'notice',
    'letter',
    'letterFit',
  ] as const;
  for (const name of names) probe.append(el('div', `hp-probe__${kebab(name)}`));
  root.append(probe);
  const sizes = names.map(
    (_, i) => (probe.children[i] as HTMLElement).getBoundingClientRect().height,
  );
  probe.remove();
  return {
    row: sizes[0],
    header: sizes[1],
    sectionGap: sizes[2],
    briefShort: sizes[3],
    fact: sizes[4],
    briefEnd: sizes[5],
    notice: sizes[6],
    letter: sizes[7],
    letterFit: sizes[8],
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
  scroller.addEventListener('pointerenter', () => panel?.hover(true));
  scroller.addEventListener('pointerleave', () => panel?.hover(false));

  const painted = new Map<string, Painted>();
  let panel: HomePanel | null = null;
  let last: HomeViewState | null = null;
  let layout: HomeLayout | null = null;
  let layoutVersion = -1;
  let metrics: HomeMetrics | null = null;
  let metricsDensity = '';
  let frame = 0;

  function layoutFor(state: HomeViewState): HomeLayout {
    if (metricsDensity !== state.density || !metrics || metrics.row <= 0) {
      root.dataset.density = state.density;
      metrics = measure(root);
      metricsDensity = state.density;
      layoutVersion = -1;
    }
    if (!layout || layoutVersion !== state.store.version) {
      layout = buildLayout(state.store, metrics);
      layoutVersion = state.store.version;
    }
    return layout;
  }

  function paintRows(state: HomeViewState, current: HomeLayout, spot: LetterSpot | null): void {
    track.style.height = `${layoutTotal(current, spot)}px`;
    const [start, end] = visibleRange(
      current,
      scroller.scrollTop,
      scroller.clientHeight,
      OVERSCAN,
      spot,
    );
    const keep = new Set<string>();
    const focused = current.rowItems[focusIndex(state.store)] ?? -1;
    for (let i = start; i < end; i += 1) {
      const item = current.items[i];
      keep.add(item.key);
      const node = place(item, state, i === spot?.item);
      node.style.transform = `translateY(${itemTop(current, i, spot)}px)`;
      if (item.kind === 'row') paintRow(painted.get(item.key)!, i === focused, state, current);
    }
    for (const [key, entry] of painted) {
      if (keep.has(key)) continue;
      const hadFocus = entry.el.contains(root.ownerDocument.activeElement);
      entry.destroy?.();
      entry.el.remove();
      painted.delete(key);
      if (hadFocus) scroller.focus({ preventScroll: true });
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
    if (entry.letter && entry.item.kind === 'row') {
      entry.el.dataset.density = state.density;
      const card = entry.el.firstElementChild!;
      card.setAttribute('aria-setsize', String(current.rowItems.length));
      card.setAttribute('aria-posinset', String(entry.item.rowIndex + 1));
      return;
    }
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

  function place(item: HomeItem, state: HomeViewState, letter: boolean): HTMLElement {
    const sig = signature(item, state, letter);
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
        ? letter
          ? letterSlot(kit, item, state, panel)
          : rowSlot(kit, item, state, panel)
        : item.kind === 'header'
          ? { el: headerNode(item), sig, item }
          : readErrorSlot(kit, item, panel);
    next.sig = sig;
    const hadFocus = entry ? entry.el.contains(root.ownerDocument.activeElement) : false;
    entry?.destroy?.();
    if (entry) entry.el.replaceWith(next.el);
    else track.append(next.el);
    painted.set(item.key, next);
    if (hadFocus) scroller.focus({ preventScroll: true });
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
    const spot = letterSpot(current, state.store, metrics!);
    if (state.reveal) {
      const item = current.rowItems[focusIndex(state.store)];
      if (item !== undefined) {
        track.style.height = `${layoutTotal(current, spot)}px`;
        scroller.scrollTop = scrollToShow(
          current,
          item,
          scroller.scrollTop,
          scroller.clientHeight,
          spot,
        );
      }
    }
    paintRows(state, current, spot);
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
