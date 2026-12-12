/**
 * The core behind an installed panel's wall in the running app, over the data layer's `Record/*` reads and
 * `Thread/act`. A section reads Home's pages and keeps that section's records (there's no per-section read yet). A
 * records change re-reads the seen records it names, by conversation or by account, and pushes what moved or went; a
 * new record reaches the panel on its next read, and the wall drops whatever falls outside the panel's grant. Full
 * text is each message's `MessageBody/get` text, the engine's sanitised plain-text rendering (the wall sends it only
 * to a full-text panel). Send, forward and delete forever ask you first (irreversible.ts).
 */
import { useMemo } from 'react';
import type {
  PanelAction,
  PanelGrant,
  PanelRecord,
  RecordChange,
} from '@aplos/contract/panels/protocol';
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
import { askOwner, hasPendingAsk } from './confirm';
import { irreversibleGranted, sectionGranted } from './grant';
import {
  isIrreversible,
  performIrreversible,
  type IrreversiblePorts,
  type IrreversibleScope,
} from './irreversible';
import { replayCoreChord, chordOfEvent } from './keys';
import { liveTheme } from './theme';
import {
  panelActionPolicy,
  REFUSALS,
  type MessageText,
  type PanelAnswer,
  type PanelCore,
  type PanelDraftScope,
} from './wall';

export const NOT_YET = "Panels can't do that yet. Nothing changed.";
export const FAILED = "That didn't go through. Nothing changed.";

/** Home pages read for one section page before the core answers with what it found. */
const MAX_PAGES = 20;
/** The records whose changes are pushed, newest read last. */
const MAX_SEEN = 200;
/** `Record/home`'s largest page; a panel may ask for more and gets at most this many a page. */
const HOME_LIMIT = 1_000;
/** Cursors remembered for one panel frame. */
const MAX_KEPT = 1_000;
/** Proposal ids retained without eviction so retries never mint a second engine op id. */
export const MAX_PANEL_OP_IDS = 2_000;
/** A thread view's largest read; a panel gets the text of a conversation's newest messages up to this many. */
const MAX_MESSAGES = 200;
/** The contract's longest text for one message. */
const MAX_TEXT = 1_000_000;

const TREATMENTS = ['line', 'brief', 'full', 'hidden'] as const;
type Treatment = (typeof TREATMENTS)[number];

export interface HomePage {
  readonly order?: readonly string[];
  readonly records: readonly PanelRecord[];
  readonly next?: string;
}

export interface AppPanelCoreOptions {
  /** When set, enforces the panel's grant directly inside the core as defense in depth. */
  readonly grant?: PanelGrant;
  /** Unique panel manifest name, scoping confirmation cancellation and ownership to this panel. */
  readonly panelId?: string;
  /** Draft ids owned by this panel/caller. */
  readonly ownedDrafts?: ReadonlySet<string>;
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

const THREAD_ACTION_BUILDERS = new Map<string, (action: PanelAction) => ThreadAction | undefined>([
  ['done', () => ({ type: 'done' })],
  [
    'later',
    action =>
      action.op === 'later'
        ? action.until === undefined
          ? { type: 'later' }
          : { type: 'later', until: action.until }
        : undefined,
  ],
  ['home', () => ({ type: 'restore' })],
  [
    'read',
    action => (action.op === 'read' ? { type: action.read ? 'read' : 'unread' } : undefined),
  ],
  [
    'label',
    action =>
      action.op === 'label'
        ? { type: 'labels', add: action.add, remove: action.remove }
        : undefined,
  ],
  ['trash', () => ({ type: 'trash' })],
]);

export function threadActionOf(action: PanelAction): ThreadAction | undefined {
  const build = typeof action.op === 'string' ? THREAD_ACTION_BUILDERS.get(action.op) : undefined;
  return build ? build(action) : undefined;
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

/** Home's cursors name records outside the grant, so a panel only ever holds a section-bound token. */
function pageTokens() {
  const cursors = new Map<string, { readonly section: string; readonly cursor: string }>();
  let minted = 0;
  return {
    token(section: string, cursor: string): string {
      minted += 1;
      const token = `page-${minted}`;
      keep(cursors, token, { section, cursor }, MAX_KEPT);
      return token;
    },
    cursor(token: string, section: string): string | undefined {
      const entry = cursors.get(token);
      return entry && entry.section === section ? entry.cursor : undefined;
    },
  };
}

/** Whether `Record/home` has already moved past `section` on this page, so no more records can follow. */
export function sectionExhausted(section: string, page: HomePage, matchedCount: number): boolean {
  if (page.next === undefined) return true;
  const last = page.records.at(-1);
  if (matchedCount > 0 && last && last.section !== section) return true;
  if (page.order) {
    const wantedIdx = page.order.indexOf(section);
    if (wantedIdx < 0) return true;
    if (last) {
      const lastIdx = page.order.indexOf(last.section);
      if (lastIdx > wantedIdx) return true;
    }
  }
  return false;
}

/**
 * A panel numbers its own proposals and starts again when it reloads, so each gets a fresh engine id (a retry keeps it).
 * Entries are never evicted (overflow refuses) so an earlier proposal id can never lose idempotence.
 */
function engineOpIds() {
  const ids = new Map<string, string>();
  return (id: string): string | undefined => {
    const known = ids.get(id);
    if (known) return known;
    if (ids.size >= MAX_PANEL_OP_IDS) return undefined;
    const fresh = `panel-${crypto.randomUUID()}`;
    ids.set(id, fresh);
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
  grant: PanelGrant | undefined,
): Promise<RecordChange | undefined> {
  const { conversationId } = before;
  const after = await ports.get(conversationId).catch(() => undefined);
  if (!after || (grant && !sectionGranted(grant, after.section))) {
    return { change: 'removed', conversationId, section: before.section };
  }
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
export function createAppPanelCore(
  ports: AppPanelPorts,
  title = 'This panel',
  options?: AppPanelCoreOptions,
): PanelCore {
  const grant = options?.grant;
  const enforceDraftOwnership = options?.grant !== undefined || options?.ownedDrafts !== undefined;
  const sendUnsupported = grant !== undefined && options?.ownedDrafts === undefined;
  const ownedDrafts = new Set<string>(options?.ownedDrafts);
  const { seen, remember } = seenRecords();
  const pages = pageTokens();
  const opIdOf = engineOpIds();
  let reading: Promise<unknown> = Promise.resolve();

  function pageOf(section: string, records: PanelRecord[], cursor: string | undefined) {
    return cursor === undefined ? { records } : { records, next: pages.token(section, cursor) };
  }

  async function readSection(section: string, after: string | undefined, asked: number) {
    if (grant && !sectionGranted(grant, section)) return { records: [] };
    let cursor = after === undefined ? undefined : pages.cursor(after, section);
    if (after !== undefined && cursor === undefined) return { records: [] };
    const limit = Math.min(asked, HOME_LIMIT);
    for (let page = 0; page < MAX_PAGES; page++) {
      const home = await ports.home(cursor === undefined ? { limit } : { after: cursor, limit });
      const records = home.records.filter(
        record => record.section === section && (!grant || sectionGranted(grant, record.section)),
      );
      const exhausted = sectionExhausted(section, home, records.length);
      cursor = exhausted ? undefined : home.next;
      if (records.length > 0 || cursor === undefined) {
        remember(records);
        return pageOf(section, records, cursor);
      }
    }
    return pageOf(section, [], cursor);
  }

  async function record(conversationId: string) {
    const found = await ports.get(conversationId).catch(() => undefined);
    if (!found) return undefined;
    if (grant && !sectionGranted(grant, found.section)) return undefined;
    remember([found]);
    return found;
  }

  async function conversationAllowed(conversationId: string): Promise<boolean> {
    if (!grant) return true;
    return (await record(conversationId)) !== undefined;
  }

  async function draftScope(draftId: string): Promise<PanelDraftScope | undefined> {
    if (sendUnsupported) return { owned: false, unsupported: true };
    if (enforceDraftOwnership && !ownedDrafts.has(draftId)) return undefined;
    const found = await ports.draft(draftId).catch(() => undefined);
    if (!found) return undefined;
    return found.threadId === undefined
      ? { owned: true }
      : { owned: true, conversationId: found.threadId };
  }

  const irreversibleScope: IrreversibleScope = {
    ...(options?.panelId !== undefined ? { panelId: options.panelId } : {}),
    ...(grant ? { isConversationAllowed: conversationAllowed } : {}),
    ...(enforceDraftOwnership
      ? { isDraftOwned: (draftId: string) => ownedDrafts.has(draftId) }
      : {}),
    onDraftCreated: draftId => void ownedDrafts.add(draftId),
  };

  async function correct(opId: string, action: Extract<PanelAction, { op: 'correct' }>) {
    if (grant && action.section !== undefined && !sectionGranted(grant, action.section))
      return { ok: false, reason: REFUSALS.section } as const;
    const current = await ports.get(action.conversationId);
    if (grant && !sectionGranted(grant, current.section))
      return { ok: false, reason: REFUSALS.outside } as const;
    const treatment = action.treatment ?? treatmentOf(current.treatment);
    if (!treatment) return { ok: false, reason: FAILED } as const;
    await ports.correct({
      opId,
      conversationId: action.conversationId,
      section: action.section ?? current.section,
      treatment,
    });
    return { ok: true } as const;
  }

  async function apply(id: string, action: PanelAction): Promise<PanelAnswer> {
    try {
      const policy = panelActionPolicy(action.op);
      if (!policy) return { ok: false, reason: NOT_YET };
      if (grant && policy.kind === 'irreversible' && !irreversibleGranted(grant, policy.op)) {
        return { ok: false, reason: REFUSALS.irreversible };
      }
      if (action.op === 'send' && sendUnsupported) return { ok: false, reason: NOT_YET };
      if (
        grant &&
        action.op === 'correct' &&
        action.section !== undefined &&
        !sectionGranted(grant, action.section)
      ) {
        return { ok: false, reason: REFUSALS.section };
      }
      if (
        grant &&
        policy.target === 'conversation' &&
        (!('conversationId' in action) || !(await conversationAllowed(action.conversationId)))
      ) {
        return { ok: false, reason: REFUSALS.outside };
      }
      const opId = opIdOf(id);
      if (!opId) return { ok: false, reason: FAILED };
      if (action.op === 'correct') return await correct(opId, action);
      if (isIrreversible(action))
        return await performIrreversible(ports, title, opId, action, irreversibleScope);
      const thread = threadActionOf(action);
      if (!thread || !('conversationId' in action)) return { ok: false, reason: NOT_YET };
      await ports.act(opId, action.conversationId, thread);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  }

  async function changes(changed: RecordsChanged): Promise<RecordChange[]> {
    const named = namedSeen(changed, seen);
    const found = await Promise.all(named.map(before => changeOf(ports, before, grant)));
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
    async text(conversationId) {
      if (grant) {
        if (grant.depth !== 'fullText') throw new Error(REFUSALS.depth);
        if (!(await conversationAllowed(conversationId))) throw new Error(REFUSALS.outside);
      }
      const messages = await textOf(ports, conversationId);
      if (grant && !(await conversationAllowed(conversationId))) throw new Error(REFUSALS.outside);
      return messages;
    },
    draftScope,
    apply,
    open(id) {
      if (!grant) {
        ports.open(id);
        return;
      }
      void conversationAllowed(id).then(allowed => {
        if (allowed) ports.open(id);
      });
    },
    key: chord => {
      if (hasPendingAsk()) return;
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
export function usePanelCore(
  frame: string,
  title: string,
  options?: AppPanelCoreOptions,
): PanelCore {
  const grant = options?.grant;
  const panelId = options?.panelId;
  const ownedDrafts = options?.ownedDrafts;
  return useMemo(() => {
    const resolved: AppPanelCoreOptions | undefined =
      grant === undefined && panelId === undefined && ownedDrafts === undefined
        ? undefined
        : {
            ...(grant !== undefined ? { grant } : {}),
            ...(panelId !== undefined ? { panelId } : {}),
            ...(ownedDrafts !== undefined ? { ownedDrafts } : {}),
          };
    return createAppPanelCore(dataPanelPorts(), title, resolved);
  }, [frame, title, grant, panelId, ownedDrafts]);
}
