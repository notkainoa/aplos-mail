// Home's half of the wall (RETHINK.md Part 3, tests/perf/wall-spike/RESULT.md): it reads its four sections through the
// protocol, shows a key's change at once, proposes it, and puts the rows back with Retry when the core refuses.
import {
  CoreToPanel,
  PANEL_PROTOCOL_VERSION,
  type PanelAction,
  type PanelKeys,
  type PanelRecord,
  type PanelTheme,
  type PanelToCore,
  type RecordChange,
} from '@aplos/contract/panels/protocol';
import type { KeyInput } from '../../../commands/types';
import { motionMs } from '../../../ui/generated/motion';
import {
  chordsForCommand,
  commandChords,
  homeKeymap,
  routeKey,
  type HomeCommand,
} from './homeKeys';
import { HOME_PANEL_MANIFEST } from './homePanelManifest';
import { laneFrom, suggestedActionFor } from './homeSections';
import * as store from './homeStore';
import type { HomeStore, TakenRow } from './homeStore';

const v = PANEL_PROTOCOL_VERSION;
/** Records per readSection page. */
export const PAGE = 500;
/** A local read that is quicker than this shows no loading line (DESIGN.md §5 rule 12). */
export const LOADING_GRACE_MS = 150;

/** After the last key, new mail waits this long before it lands (DESIGN.md §5 rule 6). */
export const HOLD_MS = motionMs('hold', 'base');
/** However busy the hands are, waiting mail lands this long after it came, unless the pointer is over the list. */
export const HOLD_CAP_MS = motionMs('hold', 'cap');

export type Density = 'roomy' | 'comfortable' | 'compact';

/** One MessagePort's worth of the wall, from the panel's side. */
export interface PanelPort {
  post(message: PanelToCore): void;
  listen(handler: (message: unknown) => void): void;
}

export interface HomeViewState {
  readonly store: HomeStore;
  readonly phase: 'starting' | 'loading' | 'ready';
  /** True once the grace period passed with nothing to show. */
  readonly showLoading: boolean;
  readonly handled: number;
  readonly why: { readonly conversationId: string; readonly text: string } | null;
  readonly density: Density;
  /** Bring the cursor's row into view on this render (keys do; scrolling does not). */
  readonly reveal: boolean;
  /** The chords for the focus letter's primary, Later and Done actions. */
  readonly hints: {
    readonly suggested: readonly string[];
    readonly later: readonly string[];
    readonly done: readonly string[];
  };
}

export interface HomeView {
  render(state: HomeViewState): void;
  applyTheme(theme: PanelTheme): void;
}

export interface HomePanelOptions {
  readonly setTimer?: (run: () => void, ms: number) => void;
  readonly now?: () => number;
}

interface Pending {
  readonly action: PanelAction;
  readonly taken: TakenRow[];
  /** The record before a change that keeps the row (read state, lane step). */
  readonly before: PanelRecord | null;
  /** Where `before` stood in its section, for a lane step; -1 otherwise. */
  readonly index: number;
}

/** A refused change, kept with its own id: Retry sends the same id (protocol `propose`). */
interface Refused {
  readonly id: string;
  readonly action: PanelAction;
}

export interface HomePanel {
  /** A keydown in the frame. Returns true when Home used it (the caller prevents the default). */
  key(event: KeyInput): boolean;
  retry(conversationId: string): void;
  retrySection(section: string): void;
  open(conversationId: string): void;
  focus(conversationId: string): void;
  /** A press on one of the focus letter's buttons: the same command its key runs, on that conversation. */
  act(command: 'mail.suggested' | 'mail.done' | 'mail.later', conversationId: string): void;
  /** The pointer came over the list (true) or left it; while it is over, new mail waits. */
  hover(over: boolean): void;
  /** The view scrolled or resized; nothing in the store changed. */
  repaint(): void;
  readonly store: HomeStore;
}

/** Home's state machine. `view` draws; everything else stays here so it can be tested without a DOM. */
export function createHomePanel(
  port: PanelPort,
  view: HomeView,
  options: HomePanelOptions = {},
): HomePanel {
  const setTimer = options.setTimer ?? ((run, ms) => void setTimeout(run, ms));
  const now = options.now ?? (() => Date.now());
  const data = store.createHomeStore();
  const pending = new Map<string, Pending>();
  const retries = new Map<string, Refused>();
  const reads = new Map<string, { section: string; first: boolean }>();
  const doneIds = new Set<string>();
  /** Conversations Home took out itself; one coming back (Undo, a refusal) never waits under hold. */
  const leftIds = new Set<string>();
  /** Keys pressed before `init` arrives wait here and replay once the keymap is known (DESIGN.md §5 rule 4). */
  const queuedKeys: KeyInput[] = [];
  let lastKeyAt = Number.NEGATIVE_INFINITY;
  let heldSince = 0;
  let hovering = false;
  let releaseTimer = false;
  let keymap = new Map<string, HomeCommand>();
  let lastKeys: PanelKeys = { bindings: [] };
  let suggestedChords: readonly string[] = ['Space'];
  let laterChords: readonly string[] = [];
  let doneChords: readonly string[] = [];
  let phase: HomeViewState['phase'] = 'starting';
  let graceOver = false;
  let handled = 0;
  let why: HomeViewState['why'] = null;
  let density: Density = 'comfortable';
  let nextId = 0;

  function render(reveal: boolean): void {
    if (data.held.size > 0 && store.homeRows(data).length === 0) store.releaseHeld(data);
    const showLoading = phase !== 'ready' && graceOver;
    const hints = {
      suggested: suggestedChords,
      later: laterChords,
      done: doneChords,
    };
    view.render({ store: data, phase, showLoading, handled, why, density, reveal, hints });
  }

  function newId(prefix: string): string {
    nextId += 1;
    return `${prefix}${nextId}`;
  }

  function readSection(section: string, after?: string): void {
    const req = newId('r');
    reads.set(req, { section, first: after === undefined });
    port.post({ v, type: 'readSection', req, section, limit: PAGE, ...(after ? { after } : {}) });
  }

  function applyKeys(keys: PanelKeys): void {
    lastKeys = keys;
    keymap = homeKeymap(keys);
    const bound = chordsForCommand(keys, 'mail.suggested');
    suggestedChords = bound.length > 0 ? bound : ['Space'];
    laterChords = chordsForCommand(keys, 'mail.later');
    doneChords = chordsForCommand(keys, 'mail.done');
  }

  function onInit(
    keys: PanelKeys,
    theme: PanelTheme,
    nextDensity: string,
    sections: readonly string[] | undefined,
    sectionLabels: Readonly<Record<string, string>> | undefined,
  ): void {
    if (sections) store.setOrder(data, sections);
    if (sectionLabels) store.setSectionLabels(data, sectionLabels);
    applyKeys(keys);
    density = asDensity(nextDensity);
    view.applyTheme(theme);
    phase = 'loading';
    setTimer(() => {
      graceOver = true;
      render(false);
    }, LOADING_GRACE_MS);
    for (const section of data.order) readSection(section);
    render(false);
    for (const queued of queuedKeys.splice(0)) key(queued);
  }

  function onSections(sections: readonly string[]): void {
    const fresh = store.setOrder(data, sections);
    if (phase !== 'starting') for (const section of fresh) readSection(section);
    render(false);
  }

  function onSectionLabels(sectionLabels: Readonly<Record<string, string>>): void {
    store.setSectionLabels(data, sectionLabels);
    render(false);
  }

  function onSection(req: string, records: readonly PanelRecord[], next: string | undefined): void {
    const read = reads.get(req);
    if (!read) return;
    reads.delete(req);
    store.receivePage(data, read.section, records, read.first);
    if (next) readSection(read.section, next);
    else store.finishSection(data, read.section);
    if (store.isLoaded(data)) phase = 'ready';
    render(false);
  }

  function onReadRefused(req: string, reason: string): void {
    const read = reads.get(req);
    if (!read) return;
    reads.delete(req);
    store.refuseSection(data, read.section, reason);
    if (store.isLoaded(data)) phase = 'ready';
    render(false);
  }

  function onConfirmed(id: string): void {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    store.dropTaken(data, entry.taken);
  }

  function onRefused(id: string, reason: string): void {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (entry.action.op === 'done') handled = Math.max(0, handled - entry.taken.length);
    for (const row of entry.taken) doneIds.delete(row.record.conversationId);
    if (entry.taken.length > 0) store.putBack(data, entry.taken, reason);
    if (entry.before && entry.index >= 0) store.restoreRecord(data, entry.before, entry.index);
    else if (entry.before) store.replaceRecord(data, entry.before);
    if (entry.before) data.errors.set(entry.before.conversationId, reason);
    if ('conversationId' in entry.action)
      retries.set(entry.action.conversationId, { id, action: entry.action });
    render(true);
  }

  /** New mail from elsewhere waits while the hands are on the list, so the row under the cursor never moves. */
  function shouldHold(change: RecordChange): boolean {
    if (store.isHeld(data, change)) return true;
    if (change.change !== 'added' || phase !== 'ready') return false;
    if (leftIds.has(change.record.conversationId)) return false;
    if (store.findRecord(data, change.record.conversationId)) return false;
    return holding() && store.homeRows(data).length > 0;
  }

  function holding(): boolean {
    const t = now();
    if (hovering) return true;
    if (data.held.size > 0 && t - heldSince >= HOLD_CAP_MS) return false;
    return t - lastKeyAt < HOLD_MS;
  }

  function scheduleRelease(): void {
    if (releaseTimer || hovering || data.held.size === 0) return;
    releaseTimer = true;
    const t = now();
    const wait = Math.min(lastKeyAt + HOLD_MS, heldSince + HOLD_CAP_MS) - t;
    setTimer(
      () => {
        releaseTimer = false;
        if (holding()) return scheduleRelease();
        if (store.releaseHeld(data)) render(false);
      },
      Math.max(0, wait),
    );
  }

  function onChanged(changes: readonly RecordChange[]): void {
    let shown = false;
    for (const change of changes) {
      if (change.change === 'added' && doneIds.delete(change.record.conversationId)) {
        handled = Math.max(0, handled - 1);
      }
      if (shouldHold(change)) {
        if (data.held.size === 0) heldSince = now();
        store.holdChange(data, change);
        shown = true;
        continue;
      }
      if (change.change === 'added') leftIds.delete(change.record.conversationId);
      shown = store.applyChange(data, change) || shown;
    }
    scheduleRelease();
    if (!shown) return;
    if (why && !store.findRecord(data, why.conversationId)) why = null;
    render(false);
  }

  function onMessage(raw: unknown): void {
    const parsed = CoreToPanel.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    switch (message.type) {
      case 'init':
        return onInit(
          message.keys,
          message.theme,
          message.density,
          message.sections,
          message.sectionLabels,
        );
      case 'sections':
        return onSections(message.sections);
      case 'sectionLabels':
        return onSectionLabels(message.sectionLabels);
      case 'section':
        return onSection(message.req, message.records, message.next);
      case 'readRefused':
        return onReadRefused(message.req, message.reason);
      case 'confirmed':
        return onConfirmed(message.id);
      case 'refused':
        return onRefused(message.id, message.reason);
      case 'changed':
        return onChanged(message.changes);
      case 'keys':
        applyKeys(message.keys);
        return render(false);
      case 'theme':
        return view.applyTheme(message.theme);
      case 'command':
        return void runExternalCommand(message.command);
      default:
        return;
    }
  }

  interface Proposal {
    readonly taken?: TakenRow[];
    readonly before?: PanelRecord;
    readonly index?: number;
    /** A Retry's id; a new change gets a new one. */
    readonly id?: string;
  }

  function propose(action: PanelAction, proposal: Proposal = {}): void {
    const id = proposal.id ?? newId('op');
    pending.set(id, {
      action,
      taken: proposal.taken ?? [],
      before: proposal.before ?? null,
      index: proposal.index ?? -1,
    });
    port.post({ v, type: 'propose', id, action });
  }

  /** Done, Later and trash take the rows out now and propose one action each. */
  function leave(
    ids: readonly string[],
    action: (conversationId: string) => PanelAction,
    retryId?: string,
  ): void {
    const taken = store.takeRows(data, ids);
    for (const row of taken) {
      const proposed = action(row.record.conversationId);
      retries.delete(row.record.conversationId);
      leftIds.add(row.record.conversationId);
      if (proposed.op === 'done') {
        handled += 1;
        doneIds.add(row.record.conversationId);
      }
      propose(proposed, { taken: [row], id: retryId });
    }
    store.clearSelection(data);
  }

  function toggleRead(ids: readonly string[]): void {
    const records = ids.map(id => store.findRecord(data, id)).filter(record => record !== null);
    const read = records.some(record => record.headers.unread);
    for (const record of records) markRead(record, read);
  }

  function markRead(record: PanelRecord, read: boolean, retryId?: string): void {
    store.replaceRecord(data, { ...record, headers: { ...record.headers, unread: !read } });
    data.errors.delete(record.conversationId);
    retries.delete(record.conversationId);
    const action: PanelAction = { op: 'read', conversationId: record.conversationId, read };
    propose(action, { before: record, id: retryId });
  }

  function stepLane(delta: -1 | 1): void {
    const row = store.focusedRow(data);
    const to = row ? laneFrom(data.order, row.section, delta) : null;
    if (!row || !to) return;
    const rows = store.homeRows(data);
    const index = store.focusIndex(data);
    const stay = rows[index + 1] ?? rows[index - 1];
    moveLane(row.record, { op: 'correct', conversationId: row.record.conversationId, section: to });
    if (stay) store.setFocus(data, stay.record.conversationId);
  }

  function moveLane(record: PanelRecord, action: PanelAction, retryId?: string): void {
    if (action.op !== 'correct' || !action.section) return;
    const index = store.indexInSection(data, record.conversationId);
    store.replaceRecord(data, { ...record, section: action.section });
    data.errors.delete(record.conversationId);
    retries.delete(record.conversationId);
    propose(action, { before: record, index, id: retryId });
  }

  function showWhy(): void {
    const row = store.focusedRow(data);
    why = row ? { conversationId: row.record.conversationId, text: row.record.why } : null;
  }

  /** Hands a key back to the core along with the focused row (and selection when the action operates on it). */
  function postKey(chord: string, includeSelection = false): void {
    const conversationId = store.focusedRow(data)?.record.conversationId;
    const selectedIds = includeSelection && data.selected.size > 0 ? store.targets(data) : [];
    port.post({
      v,
      type: 'key',
      chord,
      ...(conversationId ? { conversationId } : {}),
      ...(selectedIds.length > 0 ? { selectedIds } : {}),
    });
  }

  function runCommand(command: HomeCommand, chord?: string): boolean {
    const ids = store.targets(data);
    switch (command) {
      case 'list.down':
        store.moveFocus(data, 1);
        break;
      case 'list.up':
        store.moveFocus(data, -1);
        break;
      case 'mail.open':
        if (data.focusId) open(data.focusId);
        return true;
      case 'mail.done':
        leave(ids, conversationId => ({ op: 'done', conversationId }));
        break;
      case 'mail.later':
        leave(ids, conversationId => ({ op: 'later', conversationId }));
        break;
      case 'mail.trash':
        // Bulk Trash needs selection-aware confirmation in the core before mutating anything (commands/catalog/list.ts).
        if (data.selected.size > 0) {
          postKey(chord ?? commandChords(keymap, 'mail.trash')[0] ?? '#', true);
          return true;
        }
        leave(ids, conversationId => ({ op: 'trash', conversationId }));
        break;
      case 'mail.toggleRead':
        toggleRead(ids);
        break;
      case 'mail.laneUp':
        stepLane(-1);
        break;
      case 'mail.laneDown':
        stepLane(1);
        break;
      case 'mail.why':
        showWhy();
        render(true);
        return true;
      case 'list.select':
        store.toggleSelected(data);
        break;
      case 'list.selectRange':
        store.selectRange(data);
        break;
      case 'list.selectAll':
        store.selectAll(data);
        break;
      case 'clearSelection':
        store.clearSelection(data);
        break;
      case 'list.nextSection':
      case 'nextSection':
        store.jumpSection(data, 1);
        break;
      case 'list.previousSection':
      case 'previousSection':
        store.jumpSection(data, -1);
        break;
      default:
        return false;
    }
    why = null;
    render(true);
    return true;
  }

  /** Space on a refused row, or while a section could not be read, is Retry; otherwise it is the core's. */
  function retryByKey(): boolean {
    const id = data.focusId;
    if (id && retries.has(id) && store.focusedRow(data)?.record.conversationId === id) {
      retry(id);
      return true;
    }
    const sections = [...data.readErrors.keys()];
    for (const section of sections) retrySection(section);
    return sections.length > 0;
  }

  /** Runs the focus letter's primary action: Retry when triggered by Space key, Done locally on Updates (single row), else forwards to core. */
  function runSuggested(options: { readonly retry: boolean; readonly chord?: string }): boolean {
    if (options.retry && retryByKey()) return true;
    const row = store.focusedRow(data);
    if (!row) return false;
    if (suggestedActionFor(row.record).isDone) {
      leave([row.record.conversationId], conversationId => ({ op: 'done', conversationId }));
      why = null;
      render(true);
      return true;
    }
    postKey(options.chord ?? suggestedChords[0] ?? 'Space');
    return true;
  }

  function runExternalCommand(command: string): boolean {
    lastKeyAt = now();
    if (command === 'mail.suggested') return runSuggested({ retry: true });
    if (command === 'mail.reply' || command === 'mail.replyAll' || command === 'mail.forward') {
      if (!store.focusedRow(data)) return false;
      const fallback =
        command === 'mail.reply' ? 'r' : command === 'mail.replyAll' ? 'shift+r' : 'f';
      const chord = chordsForCommand(lastKeys, command)[0] ?? fallback;
      postKey(chord);
      return true;
    }
    return runCommand(command as HomeCommand);
  }

  function key(event: KeyInput): boolean {
    if (phase === 'starting') {
      if (routeKey(keymap, event).to === 'none') return false;
      queuedKeys.push(snapshotKeyInput(event));
      return true;
    }
    const route = routeKey(keymap, event);
    if (route.to !== 'none') lastKeyAt = now();
    if (route.to === 'panel') return runCommand(route.command, route.chord);
    if (route.to === 'core' && suggestedChords.includes(route.chord)) {
      if (retryByKey()) return true;
      const focused = store.focusedRow(data);
      if (focused && suggestedActionFor(focused.record).isDone) {
        leave([focused.record.conversationId], conversationId => ({ op: 'done', conversationId }));
        why = null;
        render(true);
        return true;
      }
    }
    if (route.to === 'core') postKey(route.chord);
    return route.to === 'core';
  }

  function retry(conversationId: string): void {
    const refused = retries.get(conversationId);
    if (!refused || !('conversationId' in refused.action)) return;
    const { id, action } = refused;
    retries.delete(conversationId);
    data.errors.delete(conversationId);
    store.setFocus(data, conversationId);
    const record = store.findRecord(data, conversationId);
    if (action.op === 'done' || action.op === 'later' || action.op === 'trash') {
      leave([conversationId], () => action, id);
    } else if (action.op === 'read' && record) {
      markRead(record, action.read, id);
    } else if (record) {
      moveLane(record, action, id);
    }
    render(true);
  }

  function retrySection(section: string): void {
    store.retrySection(data, section);
    phase = 'loading';
    readSection(section);
    render(false);
  }

  function open(conversationId: string): void {
    store.setFocus(data, conversationId);
    port.post({ v, type: 'open', conversationId });
    render(true);
  }

  function focus(conversationId: string): void {
    store.setFocus(data, conversationId);
    render(false);
  }

  function act(
    command: 'mail.suggested' | 'mail.done' | 'mail.later',
    conversationId: string,
  ): void {
    lastKeyAt = now();
    store.setFocus(data, conversationId);
    if (command === 'mail.suggested') {
      runSuggested({ retry: false });
      return;
    }
    runCommand(command);
  }

  function hover(over: boolean): void {
    hovering = over;
    if (!over) {
      lastKeyAt = Math.max(lastKeyAt, now());
      heldSince = now();
    }
    scheduleRelease();
  }

  port.listen(onMessage);
  port.post({ v, type: 'hello', panel: HOME_PANEL_MANIFEST.name });
  return {
    key,
    retry,
    retrySection,
    open,
    focus,
    act,
    hover,
    repaint: () => render(false),
    store: data,
  };
}

function snapshotKeyInput(event: KeyInput): KeyInput {
  return {
    key: event.key,
    code: event.code,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
    repeat: event.repeat,
    isComposing: event.isComposing,
  };
}

function asDensity(value: string): Density {
  return value === 'roomy' || value === 'compact' ? value : 'comfortable';
}
