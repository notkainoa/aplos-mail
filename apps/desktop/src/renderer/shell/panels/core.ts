/**
 * The core behind an installed panel's wall in the running app, over the data layer's `Record/*` reads and
 * `Thread/act`. A section reads Home's pages and keeps that section's records (there's no per-section read yet). A
 * records change re-reads the seen records it names, by conversation or by account, and pushes what moved or went; a
 * new record reaches the panel on its next read, and the wall drops whatever falls outside the panel's grant. Full
 * text is each message's `MessageBody/get` text, the engine's sanitised plain-text rendering (the wall sends it only
 * to a full-text panel). Send, forward and delete forever ask you first (irreversible.ts).
 */
import { useMemo } from 'react';
import type { PanelAction, PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import {
  api,
  subscribeRecords,
  type DataApi,
  type Message,
  type RecordsChanged,
  type ThreadAction,
} from '../../data';
import { openThread } from '../index';
import { releaseSend } from '../../screens/compose/runtime/sendHandoff';
import { askOwner } from './confirm';
import { isIrreversible, performIrreversible, type IrreversiblePorts } from './irreversible';
import { replayCoreChord, chordOfEvent } from './keys';
import { liveTheme } from './theme';
import type { MessageText, PanelAnswer, PanelCore } from './wall';

export const NOT_YET = "Panels can't do that yet. Nothing changed.";
export const FAILED = "That didn't go through. Nothing changed.";

/** Home pages read for one section page before the core answers with what it found. */
const MAX_PAGES = 20;
/** The records whose changes are pushed, newest read last. */
const MAX_SEEN = 200;
/** `Record/home`'s largest page; a panel may ask for more and gets at most this many a page. */
const HOME_LIMIT = 1_000;
/** Cursors and operation ids remembered for one panel frame. */
const MAX_KEPT = 1_000;
/** A thread view's largest read; a panel gets the text of a conversation's newest messages up to this many. */
const MAX_MESSAGES = 200;
/** The contract's longest text for one message. */
const MAX_TEXT = 1_000_000;

const TREATMENTS = ['line', 'brief', 'full', 'hidden'] as const;
type Treatment = (typeof TREATMENTS)[number];

export interface HomePage {
  readonly records: readonly PanelRecord[];
  readonly next?: string;
}

/** What the app core needs from the data layer; tests pass fakes. */
export interface AppPanelPorts extends IrreversiblePorts {
  home(args: { readonly after?: string; readonly limit: number }): Promise<HomePage>;
  get(conversationId: string): Promise<PanelRecord>;
  correct(args: {
    readonly opId: string;
    readonly conversationId: string;
    readonly section: string;
    readonly treatment: Treatment;
  }): Promise<unknown>;
  act(opId: string, conversationId: string, action: ThreadAction): Promise<unknown>;
  subscribe(listener: (changed: RecordsChanged) => void): () => void;
  open(conversationId: string): void;
}

export function threadActionOf(action: PanelAction): ThreadAction | undefined {
  switch (action.op) {
    case 'done':
      return { type: 'done' };
    case 'later':
      return action.until === undefined
        ? { type: 'later' }
        : { type: 'later', until: action.until };
    case 'home':
      return { type: 'restore' };
    case 'read':
      return { type: action.read ? 'read' : 'unread' };
    case 'label':
      return { type: 'labels', add: action.add, remove: action.remove };
    case 'trash':
      return { type: 'trash' };
    default:
      return undefined;
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.slice(0, 300);
  return FAILED;
}

function treatmentOf(value: string): Treatment | undefined {
  return TREATMENTS.find(known => known === value);
}

function keep<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  for (const old of map.keys()) {
    if (map.size <= max) break;
    map.delete(old);
  }
}

function seenRecords() {
  const seen = new Map<string, PanelRecord>();
  function remember(records: readonly PanelRecord[]) {
    for (const record of records) keep(seen, record.conversationId, record, MAX_SEEN);
  }
  return { seen, remember };
}

/** Home's cursors name records outside the grant, so a panel only ever holds a token for one. */
function pageTokens() {
  const cursors = new Map<string, string>();
  let minted = 0;
  return {
    token(cursor: string): string {
      minted += 1;
      const token = `page-${minted}`;
      keep(cursors, token, cursor, MAX_KEPT);
      return token;
    },
    cursor: (token: string) => cursors.get(token),
  };
}

/** A panel numbers its own proposals and starts again when it reloads, so each gets a fresh engine id (a retry keeps it). */
function engineOpIds() {
  const ids = new Map<string, string>();
  return (id: string): string => {
    const known = ids.get(id);
    if (known) return known;
    const fresh = `panel-${crypto.randomUUID()}`;
    keep(ids, id, fresh, MAX_KEPT);
    return fresh;
  };
}

function senderOf(message: Message): MessageText['from'] {
  const from: { name?: string; address?: string } = {};
  if (message.from?.name) from.name = message.from.name.slice(0, 200);
  if (message.from?.address) from.address = message.from.address.slice(0, 320);
  return from;
}

type ThreadQuery = (args: {
  spec: { kind: 'thread'; threadId: string };
  anchor?: { position: number };
  limit: number;
}) => Promise<{
  readonly ids: readonly string[];
  readonly position: number;
  readonly total: number;
}>;

/** A thread's newest `MAX_MESSAGES` message ids, oldest first (a thread view reads from its oldest). */
export async function newestIds(query: ThreadQuery, threadId: string): Promise<readonly string[]> {
  const spec = { kind: 'thread', threadId } as const;
  const first = await query({ spec, limit: MAX_MESSAGES });
  if (first.total <= first.position + first.ids.length) return first.ids;
  const position = Math.max(0, first.total - MAX_MESSAGES);
  return (await query({ spec, anchor: { position }, limit: MAX_MESSAGES })).ids;
}

/** The conversation's messages, oldest first, each with its plain text (its snippet when the body can't be read). */
async function textOf(ports: AppPanelPorts, conversationId: string): Promise<MessageText[]> {
  const ids = await ports.messageIds(conversationId);
  if (ids.length === 0) return [];
  const byId = new Map((await ports.messages(ids)).map(message => [message.id, message]));
  const messages = ids.flatMap(id => byId.get(id) ?? []);
  return Promise.all(
    messages.map(async message => ({
      messageId: message.id,
      from: senderOf(message),
      date: message.date,
      text: (await ports.body(message.id).catch(() => message.snippet)).slice(0, MAX_TEXT),
    })),
  );
}

async function changeOf(
  ports: AppPanelPorts,
  before: PanelRecord,
): Promise<RecordChange | undefined> {
  const { conversationId } = before;
  const after = await ports.get(conversationId).catch(() => undefined);
  if (!after) return { change: 'removed', conversationId, section: before.section };
  if (JSON.stringify(after) === JSON.stringify(before)) return undefined;
  if (after.section === before.section) return { change: 'moved', record: after };
  return { change: 'moved', record: after, from: before.section };
}

/** The seen records a change names, by conversation or by account; the core never reads mail the panel hasn't seen,
 * since it can't tell whether the grant covers it. */
function namedSeen(changed: RecordsChanged, seen: ReadonlyMap<string, PanelRecord>): PanelRecord[] {
  if (changed.all) return [...seen.values()];
  const ids = new Set(changed.conversationIds);
  const accounts = new Set(changed.accountIds);
  return [...seen.values()].filter(r => ids.has(r.conversationId) || accounts.has(r.accountId));
}

/** `title` names the panel on the core's card. */
export function createAppPanelCore(ports: AppPanelPorts, title = 'This panel'): PanelCore {
  const { seen, remember } = seenRecords();
  const pages = pageTokens();
  const opIdOf = engineOpIds();
  let reading: Promise<unknown> = Promise.resolve();

  function pageOf(records: PanelRecord[], cursor: string | undefined) {
    return cursor === undefined ? { records } : { records, next: pages.token(cursor) };
  }

  async function readSection(section: string, after: string | undefined, asked: number) {
    let cursor = after === undefined ? undefined : pages.cursor(after);
    if (after !== undefined && cursor === undefined) return { records: [] };
    const limit = Math.min(asked, HOME_LIMIT);
    for (let page = 0; page < MAX_PAGES; page++) {
      const home = await ports.home(cursor === undefined ? { limit } : { after: cursor, limit });
      const records = home.records.filter(record => record.section === section);
      cursor = home.next;
      if (records.length > 0 || cursor === undefined) {
        remember(records);
        return pageOf(records, cursor);
      }
    }
    return pageOf([], cursor);
  }

  async function record(conversationId: string) {
    const found = await ports.get(conversationId).catch(() => undefined);
    if (found) remember([found]);
    return found;
  }

  async function correct(id: string, action: Extract<PanelAction, { op: 'correct' }>) {
    const current = await ports.get(action.conversationId);
    const treatment = action.treatment ?? treatmentOf(current.treatment);
    if (!treatment) return { ok: false, reason: FAILED } as const;
    await ports.correct({
      opId: opIdOf(id),
      conversationId: action.conversationId,
      section: action.section ?? current.section,
      treatment,
    });
    return { ok: true } as const;
  }

  async function apply(id: string, action: PanelAction): Promise<PanelAnswer> {
    try {
      if (action.op === 'correct') return await correct(id, action);
      if (isIrreversible(action))
        return await performIrreversible(ports, title, opIdOf(id), action);
      const thread = threadActionOf(action);
      if (!thread || !('conversationId' in action)) return { ok: false, reason: NOT_YET };
      await ports.act(opIdOf(id), action.conversationId, thread);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  }

  async function changes(changed: RecordsChanged): Promise<RecordChange[]> {
    const named = namedSeen(changed, seen);
    const found = await Promise.all(named.map(before => changeOf(ports, before)));
    const out = found.filter((change): change is RecordChange => change !== undefined);
    for (const change of out) {
      if (change.change === 'removed') seen.delete(change.conversationId);
      else remember([change.record]);
    }
    return out;
  }

  function onChange(listener: (changes: RecordChange[]) => void) {
    let active = true;
    const stop = ports.subscribe(changed => {
      reading = reading
        .then(() => (active ? changes(changed) : []))
        .then(out => {
          if (!active || out.length === 0) return;
          try {
            listener(out);
          } catch {
            /* a throwing listener must not poison later record pushes */
          }
        })
        .catch(() => undefined);
    });
    return () => {
      active = false;
      stop();
    };
  }

  return {
    readSection,
    record,
    text: conversationId => textOf(ports, conversationId),
    apply,
    open: id => ports.open(id),
    key: chord => {
      const core = chordOfEvent({ key: chord });
      if (core) replayCoreChord(core);
    },
    keys: () => ({ bindings: [] }),
    theme: () => liveTheme(),
    density: () => 'comfortable',
    onChange,
  };
}

type ActArgs = Parameters<DataApi['thread']['act']>[0];
type CorrectArgs = Parameters<DataApi['record']['correct']>[0];

export function dataPanelPorts(): AppPanelPorts {
  return {
    home: args => api.record.home(args),
    get: async conversationId => (await api.record.get({ conversationId })).record,
    correct: args => api.record.correct(args as CorrectArgs),
    act: (opId, conversationId, action) =>
      api.thread.act({ opId, ids: [conversationId], action } as ActArgs).receipt,
    subscribe: subscribeRecords,
    open: id => openThread(id),
    messageIds: threadId => newestIds(args => api.view.query(args), threadId),
    messages: async ids => (await api.message.get({ ids: [...ids] })).list,
    body: async messageId => (await api.messageBody.get({ messageId })).text,
    draft: async id => (await api.draft.get({ ids: [id] })).list[0],
    saveDraft: async (opId, fields) => (await api.draft.set({ opId, fields })).draft,
    async send(opId, draftId, revision) {
      const { submission } = await api.submission.set({
        opId,
        action: { type: 'send', draftId, revision },
      });
      // The shell's toast stack shows its Undo Send, as for a send whose composer closed.
      releaseSend(submission.id, true, submission);
    },
    ask: askOwner,
  };
}

/** One core per frame: `frame` changes when the frame is replaced, and the new panel starts its ids again. */
export function usePanelCore(frame: string, title: string): PanelCore {
  return useMemo(() => createAppPanelCore(dataPanelPorts(), title), [frame, title]);
}
