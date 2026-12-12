/**
 * The core's side of the wall (RETHINK Part 3 items 13, 14 and 30): every message from the panel is checked against
 * the contract and dropped when it does not parse, reads are answered only inside the grant, proposed changes go
 * through the engine and come back confirmed or refused, and record changes are pushed filtered by the grant. Every
 * message to the panel is parsed too, which strips any field the contract does not list (a stray body never crosses).
 */
import type { PanelManifest } from '@aplos/contract/panels/manifest';
import {
  CoreToPanel,
  PANEL_PROTOCOL_VERSION,
  PanelMessageText,
  PanelToCore,
  type PanelAction,
  type PanelGrant,
  type PanelKeys,
  type PanelRecord,
  type PanelTheme,
  type RecordChange,
} from '@aplos/contract/panels/protocol';
import type { z } from 'zod/mini';
import { hasPendingAsk } from './confirm';
import { irreversibleGranted, sectionGranted } from './grant';

export type MessageText = z.infer<typeof PanelMessageText>;
type FromPanel = PanelToCore;
type ToPanel = CoreToPanel;
type Density = 'roomy' | 'comfortable' | 'compact';

/** The engine's answer to a proposed change. */
export type PanelAnswer = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Granted focus and selection context carried by a forwarded key message from the panel. */
export interface PanelKeyContext {
  readonly conversationId?: string;
  readonly selectedIds?: readonly string[];
}

/** Ownership and conversation scope of a draft a panel asks to send. */
export interface PanelDraftScope {
  /** True only when this panel/caller owns the draft. */
  readonly owned: boolean;
  /** The conversation this draft belongs to (reply/forward), if any. */
  readonly conversationId?: string;
  /** True when the core does not support panel-owned draft sending yet. */
  readonly unsupported?: boolean;
}

/** What the wall needs from the core. Tests and the preview use a fake; the shell wires the engine. */
export interface PanelCore {
  readSection(
    section: string,
    after: string | undefined,
    limit: number,
  ): Promise<{ records: PanelRecord[]; next?: string }>;
  record(conversationId: string): Promise<PanelRecord | undefined>;
  text(conversationId: string): Promise<MessageText[]>;
  /** Ownership and conversation scope for `send`; absent denies `send` by default. */
  draftScope?(draftId: string): Promise<PanelDraftScope | undefined>;
  /** Applies the change through the engine; an irreversible one asks the owner first. Same `id`, same change. */
  apply(id: string, action: PanelAction): Promise<PanelAnswer>;
  /** Shows the conversation in the core's safe mail frame. */
  open(conversationId: string): void;
  /** A key the panel handed back to the core, with any granted conversation context it named. */
  key(chord: string, context?: PanelKeyContext): void;
  keys(): PanelKeys;
  theme(): PanelTheme;
  density(): Density;
  onChange(listener: (changes: RecordChange[]) => void): () => void;
  /** The home order, once the core knows it. */
  sections?(): readonly string[] | undefined;
  onSections?(listener: (sections: readonly string[]) => void): () => void;
  /** Optional display labels for sections (for example, `needsYou: 'Inbox'` when AI sorting is off). */
  sectionLabels?(): Readonly<Record<string, string>> | undefined;
  onSectionLabels?(listener: (labels: Readonly<Record<string, string>>) => void): () => void;
}

/** Why a message did not cross; never the message itself. */
export type DropReason = 'invalid' | 'beforeHello' | 'wrongPanel' | 'outgoing';

export interface WallOptions {
  readonly manifest: PanelManifest;
  readonly grant: PanelGrant;
  readonly core: PanelCore;
  readonly post: (message: ToPanel) => void;
  readonly onDrop?: (reason: DropReason) => void;
  /** The panel said hello and has its `init`: commands reach it from now on. */
  readonly onGreeted?: () => void;
}

export interface PanelWall {
  /** One raw message from the panel's port. Resolves once it is answered (or dropped). */
  receive(raw: unknown): Promise<void>;
  /**
   * Tells the panel which conversation to show (on open, and on every J / K). One outside the grant is never sent;
   * one before hello waits for init.
   */
  show(conversationId: string): Promise<void>;
  /** A palette or key command of the panel's own, by its manifest id. */
  command(id: string): void;
  theme(theme: PanelTheme): void;
  close(): void;
}

export type PanelActionPolicy =
  | { readonly kind: 'reversible'; readonly target: 'conversation' }
  | {
      readonly kind: 'irreversible';
      readonly op: 'send' | 'forward' | 'deleteForever';
      readonly target: 'conversation' | 'draft';
    };

/** Single deny-by-default policy table for every panel action op (Map avoids prototype lookups). */
const ACTION_POLICIES: ReadonlyMap<string, PanelActionPolicy> = new Map<string, PanelActionPolicy>([
  ['done', { kind: 'reversible', target: 'conversation' }],
  ['later', { kind: 'reversible', target: 'conversation' }],
  ['home', { kind: 'reversible', target: 'conversation' }],
  ['read', { kind: 'reversible', target: 'conversation' }],
  ['label', { kind: 'reversible', target: 'conversation' }],
  ['trash', { kind: 'reversible', target: 'conversation' }],
  ['correct', { kind: 'reversible', target: 'conversation' }],
  ['send', { kind: 'irreversible', op: 'send', target: 'draft' }],
  ['forward', { kind: 'irreversible', op: 'forward', target: 'conversation' }],
  ['deleteForever', { kind: 'irreversible', op: 'deleteForever', target: 'conversation' }],
]);

/** Looks up the policy for an action op; unlisted or prototype keys return undefined (denied). */
export function panelActionPolicy(op: unknown): PanelActionPolicy | undefined {
  return typeof op === 'string' ? ACTION_POLICIES.get(op) : undefined;
}

export const REFUSALS = {
  outside: "That conversation isn't in this panel's mail.",
  section: "That section isn't in this panel's mail.",
  depth: "This panel can't read message text.",
  irreversible: "This panel can't do that.",
  unsupported: "This panel can't do that.",
  notYet: "Panels can't do that yet. Nothing changed.",
  failed: "That didn't go through. Try again.",
} as const;

const v = PANEL_PROTOCOL_VERSION;
export const MAX_PENDING_PROPOSALS = 64;
export const MAX_CONFIRMED_PROPOSALS = 2_000;
const MAX_SEEN_SECTIONS = 2_000;

export function keepBounded<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  for (const old of map.keys()) {
    if (map.size <= max) break;
    map.delete(old);
  }
}

function visibleChange(
  grant: PanelGrant,
  change: RecordChange,
  seenSections?: Map<string, string>,
): RecordChange | undefined {
  if (change.change === 'removed') {
    seenSections?.delete(change.conversationId);
    return sectionGranted(grant, change.section) ? change : undefined;
  }
  const inside = sectionGranted(grant, change.record.section);
  if (change.change === 'added') {
    if (!inside) return undefined;
    if (seenSections)
      keepBounded(
        seenSections,
        change.record.conversationId,
        change.record.section,
        MAX_SEEN_SECTIONS,
      );
    return change;
  }
  const tracked = seenSections?.get(change.record.conversationId);
  const from = change.from ?? tracked;
  const cameFromInside = from !== undefined && sectionGranted(grant, from);
  if (inside) {
    if (seenSections)
      keepBounded(
        seenSections,
        change.record.conversationId,
        change.record.section,
        MAX_SEEN_SECTIONS,
      );
    return change.from !== undefined && !sectionGranted(grant, change.from)
      ? { change: 'added', record: change.record }
      : change;
  }
  seenSections?.delete(change.record.conversationId);
  if (!cameFromInside) return undefined;
  return { change: 'removed', conversationId: change.record.conversationId, section: from };
}

/** The changes the panel may see, with a move across the grant's edge turned into an add or a remove. */
export function visibleChanges(
  grant: PanelGrant,
  changes: readonly RecordChange[],
  seenSections?: Map<string, string>,
): RecordChange[] {
  const out: RecordChange[] = [];
  for (const change of changes) {
    const seen = visibleChange(grant, change, seenSections);
    if (seen) out.push(seen);
  }
  return out;
}

function conversationOf(action: PanelAction): string | undefined {
  return 'conversationId' in action && typeof action.conversationId === 'string'
    ? action.conversationId
    : undefined;
}

function orderKey(sections: readonly string[]): string {
  return sections.join('\0');
}

interface PendingProposal {
  readonly fingerprint: string;
  readonly promise: Promise<PanelAnswer>;
}

export function createPanelWall(options: WallOptions): PanelWall {
  const { manifest, grant, core, post } = options;
  const drop = (reason: DropReason) => options.onDrop?.(reason);
  const pending = new Map<string, PendingProposal>();
  const confirmed = new Map<string, string>();
  const seenSections = new Map<string, string>();
  let greeted = false;
  let closed = false;
  const unsubscribes: (() => void)[] = [];
  let shown: string | undefined;
  let lastSectionsKey: string | undefined;

  function send(message: ToPanel) {
    if (closed) return;
    const parsed = CoreToPanel.safeParse(message);
    if (parsed.success) post(parsed.data);
    else drop('outgoing');
  }

  function grantedOrder(order: readonly string[]): string[] {
    return order.filter(section => sectionGranted(grant, section));
  }

  function rememberVisible(record: PanelRecord): void {
    keepBounded(seenSections, record.conversationId, record.section, MAX_SEEN_SECTIONS);
  }

  async function visible(conversationId: string): Promise<PanelRecord | undefined> {
    const record = await core.record(conversationId);
    if (!record || !sectionGranted(grant, record.section)) return undefined;
    rememberVisible(record);
    return record;
  }

  let lastOrder: string[] | undefined;
  let lastLabelsKey = '';

  function grantedLabels(
    labels: Readonly<Record<string, string>> | undefined,
  ): Record<string, string> | undefined {
    if (!labels) return undefined;
    const out: Record<string, string> = {};
    for (const [section, label] of Object.entries(labels)) {
      if (sectionGranted(grant, section)) out[section] = label;
    }
    return out;
  }

  function labelsKey(labels: Record<string, string> | undefined): string {
    if (!labels) return '';
    return JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
  }

  function hello(panel: string) {
    if (panel !== manifest.name) return drop('wrongPanel');
    if (greeted) return undefined;
    greeted = true;
    unsubscribes.push(
      core.onChange(changes => {
        const seen = visibleChanges(grant, changes, seenSections);
        if (seen.length > 0) send({ v, type: 'changed', changes: seen });
      }),
    );
    const onSections = core.onSections?.(order => {
      const visibleOrder = grantedOrder(order);
      const nextKey = orderKey(visibleOrder);
      if (nextKey === lastSectionsKey) return;
      lastSectionsKey = nextKey;
      lastOrder = visibleOrder;
      const visibleLabels = grantedLabels(core.sectionLabels?.());
      lastLabelsKey = labelsKey(visibleLabels);
      send({
        v,
        type: 'sections',
        sections: visibleOrder,
        ...(visibleLabels ? { sectionLabels: visibleLabels } : {}),
      });
    });
    if (onSections) unsubscribes.push(onSections);
    const onSectionLabels = core.onSectionLabels?.(labels => {
      const visibleLabels = grantedLabels(labels);
      const nextLabelsKey = labelsKey(visibleLabels);
      if (nextLabelsKey === lastLabelsKey) return;
      lastLabelsKey = nextLabelsKey;
      const visibleOrder = lastOrder ?? grantedOrder(core.sections?.() ?? []);
      send({
        v,
        type: 'sections',
        sections: visibleOrder,
        ...(visibleLabels ? { sectionLabels: visibleLabels } : {}),
      });
    });
    if (onSectionLabels) unsubscribes.push(onSectionLabels);
    const order = core.sections?.();
    const initialOrder = order ? grantedOrder(order) : undefined;
    if (initialOrder) {
      lastSectionsKey = orderKey(initialOrder);
      lastOrder = initialOrder;
    }
    const initialLabels = grantedLabels(core.sectionLabels?.());
    lastLabelsKey = labelsKey(initialLabels);
    send({
      v,
      type: 'init',
      grant,
      keys: core.keys(),
      theme: core.theme(),
      density: core.density(),
      ...(initialOrder ? { sections: initialOrder } : {}),
      ...(initialLabels ? { sectionLabels: initialLabels } : {}),
    });
    options.onGreeted?.();
    if (shown !== undefined) void showNow(shown);
    return undefined;
  }

  async function showNow(conversationId: string) {
    const inside = await visible(conversationId);
    if (inside && shown === conversationId) send({ v, type: 'show', conversationId });
  }

  async function readSection(
    req: string,
    section: string,
    after: string | undefined,
    limit: number,
  ) {
    if (!sectionGranted(grant, section))
      return send({ v, type: 'readRefused', req, reason: REFUSALS.section });
    const page = await core.readSection(section, after, limit);
    const records = page.records.filter(
      record => record.section === section && sectionGranted(grant, record.section),
    );
    for (const record of records) rememberVisible(record);
    return send({ v, type: 'section', req, section, records, next: page.next });
  }

  async function readConversation(req: string, conversationId: string) {
    const record = await visible(conversationId);
    if (!record) return send({ v, type: 'readRefused', req, reason: REFUSALS.outside });
    return send({ v, type: 'conversation', req, record });
  }

  async function readText(req: string, conversationId: string) {
    if (grant.depth !== 'fullText')
      return send({ v, type: 'readRefused', req, reason: REFUSALS.depth });
    if (!(await visible(conversationId)))
      return send({ v, type: 'readRefused', req, reason: REFUSALS.outside });
    const messages = await core.text(conversationId).catch(() => undefined);
    if (!messages) return send({ v, type: 'readRefused', req, reason: REFUSALS.failed });
    if (!(await visible(conversationId)))
      return send({ v, type: 'readRefused', req, reason: REFUSALS.outside });
    return send({ v, type: 'text', req, conversationId, messages });
  }

  type DraftCheck = 'allowed' | 'outside' | 'unsupported';

  async function draftCheck(draftId: string): Promise<DraftCheck> {
    if (!core.draftScope) return 'outside';
    const scope = await core.draftScope(draftId).catch(() => undefined);
    if (!scope) return 'outside';
    if (scope.unsupported) return 'unsupported';
    if (!scope.owned) return 'outside';
    if (scope.conversationId !== undefined)
      return (await visible(scope.conversationId)) !== undefined ? 'allowed' : 'outside';
    return 'allowed';
  }

  async function judge(id: string, action: PanelAction): Promise<PanelAnswer> {
    const policy = panelActionPolicy(action.op);
    if (!policy) return { ok: false, reason: REFUSALS.unsupported };
    if (policy.kind === 'irreversible' && !irreversibleGranted(grant, policy.op))
      return { ok: false, reason: REFUSALS.irreversible };
    if (
      action.op === 'correct' &&
      action.section !== undefined &&
      !sectionGranted(grant, action.section)
    )
      return { ok: false, reason: REFUSALS.section };
    if (policy.target === 'draft') {
      if (action.op !== 'send') return { ok: false, reason: REFUSALS.outside };
      const check = await draftCheck(action.draftId);
      if (check === 'unsupported') return { ok: false, reason: REFUSALS.notYet };
      if (check !== 'allowed') return { ok: false, reason: REFUSALS.outside };
    } else {
      const conversationId = conversationOf(action);
      if (conversationId === undefined || !(await visible(conversationId)))
        return { ok: false, reason: REFUSALS.outside };
    }
    return core.apply(id, action).catch(() => ({ ok: false, reason: REFUSALS.failed }) as const);
  }

  async function propose(id: string, action: PanelAction) {
    const fingerprint = JSON.stringify(action);
    const done = confirmed.get(id);
    if (done !== undefined) {
      if (done !== fingerprint) return send({ v, type: 'refused', id, reason: REFUSALS.failed });
      return send({ v, type: 'confirmed', id });
    }
    const inFlight = pending.get(id);
    if (inFlight) {
      if (inFlight.fingerprint !== fingerprint)
        return send({ v, type: 'refused', id, reason: REFUSALS.failed });
      const result = await inFlight.promise;
      return result.ok
        ? send({ v, type: 'confirmed', id })
        : send({ v, type: 'refused', id, reason: result.reason });
    }
    if (
      pending.size >= MAX_PENDING_PROPOSALS ||
      confirmed.size + pending.size >= MAX_CONFIRMED_PROPOSALS
    )
      return send({ v, type: 'refused', id, reason: REFUSALS.failed });
    const entry: PendingProposal = { fingerprint, promise: judge(id, action) };
    pending.set(id, entry);
    let result: PanelAnswer;
    try {
      result = await entry.promise;
    } finally {
      if (pending.get(id) === entry) pending.delete(id);
    }
    if (result.ok) {
      confirmed.set(id, fingerprint);
      return send({ v, type: 'confirmed', id });
    }
    // Retry sends the same id, so a refused one may ask the engine again; a confirmed one never applies twice.
    return send({ v, type: 'refused', id, reason: result.reason });
  }

  async function open(conversationId: string) {
    if (!(await visible(conversationId)) || closed) return;
    core.open(conversationId);
  }

  async function forwardKey(
    chord: string,
    conversationId: string | undefined,
    selectedIds: readonly string[] | undefined,
  ) {
    // Never replay a panel's synthetic key while an irreversible confirmation card is open.
    if (hasPendingAsk()) return;
    if (conversationId === undefined && selectedIds === undefined) {
      if (!closed) core.key(chord);
      return;
    }
    const context: { conversationId?: string; selectedIds?: string[] } = {};
    if (conversationId !== undefined) {
      const ok = await visible(conversationId);
      if (closed || hasPendingAsk()) return;
      if (ok) context.conversationId = conversationId;
    }
    if (selectedIds !== undefined) {
      const unique = [...new Set(selectedIds)];
      const granted: string[] = [];
      const BATCH = 16;
      for (let i = 0; i < unique.length; i += BATCH) {
        const slice = unique.slice(i, i + BATCH);
        const checked = await Promise.all(slice.map(id => visible(id)));
        if (closed || hasPendingAsk()) return;
        for (let j = 0; j < slice.length; j += 1) {
          if (checked[j]) granted.push(slice[j]!);
        }
      }
      if (granted.length > 0) context.selectedIds = granted;
    }
    if (!closed && !hasPendingAsk()) core.key(chord, context);
  }

  /** Single deny-by-default message chokepoint: unlisted or prototype types are dropped. */
  const messageHandlers = new Map<FromPanel['type'], (message: FromPanel) => Promise<void> | void>([
    ['hello', message => (message.type === 'hello' ? hello(message.panel) : undefined)],
    [
      'readSection',
      message =>
        message.type === 'readSection'
          ? readSection(message.req, message.section, message.after, message.limit)
          : undefined,
    ],
    [
      'readConversation',
      message =>
        message.type === 'readConversation'
          ? readConversation(message.req, message.conversationId)
          : undefined,
    ],
    [
      'readKeys',
      message =>
        message.type === 'readKeys'
          ? send({ v, type: 'keys', req: message.req, keys: core.keys() })
          : undefined,
    ],
    [
      'readTheme',
      message =>
        message.type === 'readTheme'
          ? send({ v, type: 'theme', req: message.req, theme: core.theme() })
          : undefined,
    ],
    [
      'readText',
      message =>
        message.type === 'readText' ? readText(message.req, message.conversationId) : undefined,
    ],
    [
      'propose',
      message => (message.type === 'propose' ? propose(message.id, message.action) : undefined),
    ],
    ['open', message => (message.type === 'open' ? open(message.conversationId) : undefined)],
    [
      'key',
      message =>
        message.type === 'key'
          ? forwardKey(message.chord, message.conversationId, message.selectedIds)
          : undefined,
    ],
  ]);

  async function handle(message: FromPanel): Promise<void> {
    const handler = messageHandlers.get(message.type);
    if (!handler) return drop('invalid');
    await handler(message);
  }

  async function failRead(message: FromPanel) {
    if ('req' in message)
      send({ v, type: 'readRefused', req: message.req, reason: REFUSALS.failed });
  }

  return {
    async receive(raw) {
      if (closed) return;
      const parsed = PanelToCore.safeParse(raw);
      if (!parsed.success) return drop('invalid');
      if (!messageHandlers.has(parsed.data.type)) return drop('invalid');
      if (!greeted && parsed.data.type !== 'hello') return drop('beforeHello');
      await handle(parsed.data).catch(() => failRead(parsed.data));
    },
    async show(conversationId) {
      shown = conversationId;
      if (greeted) await showNow(conversationId);
    },
    command(id) {
      if (greeted && manifest.commands.some(command => command.id === id))
        send({ v, type: 'command', command: id });
    },
    theme(theme) {
      if (greeted) send({ v, type: 'theme', theme });
    },
    close() {
      closed = true;
      for (const stop of unsubscribes.splice(0)) stop();
    },
  };
}
