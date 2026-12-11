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
import { sectionGranted } from './grant';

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

/** What the wall needs from the core. Tests and the preview use a fake; the shell wires the engine. */
export interface PanelCore {
  readSection(
    section: string,
    after: string | undefined,
    limit: number,
  ): Promise<{ records: PanelRecord[]; next?: string }>;
  record(conversationId: string): Promise<PanelRecord | undefined>;
  text(conversationId: string): Promise<MessageText[]>;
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

const IRREVERSIBLE = new Set<string>(['send', 'forward', 'deleteForever']);

export const REFUSALS = {
  outside: "That conversation isn't in this panel's mail.",
  section: "That section isn't in this panel's mail.",
  depth: "This panel can't read message text.",
  irreversible: "This panel can't do that.",
  failed: "That didn't go through. Try again.",
} as const;

const v = PANEL_PROTOCOL_VERSION;

function visibleChange(grant: PanelGrant, change: RecordChange): RecordChange | undefined {
  if (change.change === 'removed')
    return sectionGranted(grant, change.section) ? change : undefined;
  const inside = sectionGranted(grant, change.record.section);
  if (change.change === 'added') return inside ? change : undefined;
  const from = change.from;
  const cameFromInside = from !== undefined && sectionGranted(grant, from);
  if (inside)
    return from !== undefined && !cameFromInside
      ? { change: 'added', record: change.record }
      : change;
  if (!cameFromInside) return undefined;
  return { change: 'removed', conversationId: change.record.conversationId, section: from };
}

/** The changes the panel may see, with a move across the grant's edge turned into an add or a remove. */
export function visibleChanges(
  grant: PanelGrant,
  changes: readonly RecordChange[],
): RecordChange[] {
  const out: RecordChange[] = [];
  for (const change of changes) {
    const seen = visibleChange(grant, change);
    if (seen) out.push(seen);
  }
  return out;
}

function conversationOf(action: PanelAction): string | undefined {
  return 'conversationId' in action ? action.conversationId : undefined;
}

export function createPanelWall(options: WallOptions): PanelWall {
  const { manifest, grant, core, post } = options;
  const drop = (reason: DropReason) => options.onDrop?.(reason);
  const answers = new Map<string, Promise<PanelAnswer>>();
  let greeted = false;
  let closed = false;
  const unsubscribes: (() => void)[] = [];
  let shown: string | undefined;

  function send(message: ToPanel) {
    if (closed) return;
    const parsed = CoreToPanel.safeParse(message);
    if (parsed.success) post(parsed.data);
    else drop('outgoing');
  }

  function grantedOrder(order: readonly string[]): string[] {
    return order.filter(section => sectionGranted(grant, section));
  }

  async function visible(conversationId: string): Promise<PanelRecord | undefined> {
    const record = await core.record(conversationId);
    return record && sectionGranted(grant, record.section) ? record : undefined;
  }

  function hello(panel: string) {
    if (panel !== manifest.name) return drop('wrongPanel');
    if (greeted) return undefined;
    greeted = true;
    unsubscribes.push(
      core.onChange(changes => {
        const seen = visibleChanges(grant, changes);
        if (seen.length > 0) send({ v, type: 'changed', changes: seen });
      }),
    );
    const onSections = core.onSections?.(order => {
      send({ v, type: 'sections', sections: grantedOrder(order) });
    });
    if (onSections) unsubscribes.push(onSections);
    const order = core.sections?.();
    send({
      v,
      type: 'init',
      grant,
      keys: core.keys(),
      theme: core.theme(),
      density: core.density(),
      ...(order ? { sections: grantedOrder(order) } : {}),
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
    const records = page.records.filter(record => sectionGranted(grant, record.section));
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
    return send({ v, type: 'text', req, conversationId, messages });
  }

  async function judge(id: string, action: PanelAction): Promise<PanelAnswer> {
    if (IRREVERSIBLE.has(action.op) && !grant.irreversible.some(op => op === action.op))
      return { ok: false, reason: REFUSALS.irreversible };
    const conversationId = conversationOf(action);
    if (conversationId !== undefined && !(await visible(conversationId)))
      return { ok: false, reason: REFUSALS.outside };
    return core.apply(id, action).catch(() => ({ ok: false, reason: REFUSALS.failed }) as const);
  }

  async function propose(id: string, action: PanelAction) {
    let answer = answers.get(id);
    if (!answer) {
      answer = judge(id, action);
      answers.set(id, answer);
    }
    const result = await answer;
    if (result.ok) return send({ v, type: 'confirmed', id });
    // Retry sends the same id, so a refused one may ask the engine again; a confirmed one never applies twice.
    answers.delete(id);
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
    if (conversationId === undefined && selectedIds === undefined) {
      if (!closed) core.key(chord);
      return;
    }
    const context: { conversationId?: string; selectedIds?: string[] } = {};
    if (conversationId !== undefined) {
      const ok = await visible(conversationId);
      if (closed) return;
      if (ok) context.conversationId = conversationId;
    }
    if (selectedIds !== undefined) {
      const unique = [...new Set(selectedIds)];
      const granted: string[] = [];
      const BATCH = 16;
      for (let i = 0; i < unique.length; i += BATCH) {
        const slice = unique.slice(i, i + BATCH);
        const checked = await Promise.all(slice.map(id => visible(id)));
        if (closed) return;
        for (let j = 0; j < slice.length; j += 1) {
          if (checked[j]) granted.push(slice[j]!);
        }
      }
      if (granted.length > 0) context.selectedIds = granted;
    }
    if (!closed) core.key(chord, context);
  }

  async function handle(message: FromPanel): Promise<void> {
    switch (message.type) {
      case 'hello':
        return hello(message.panel);
      case 'readSection':
        return readSection(message.req, message.section, message.after, message.limit);
      case 'readConversation':
        return readConversation(message.req, message.conversationId);
      case 'readKeys':
        return send({ v, type: 'keys', req: message.req, keys: core.keys() });
      case 'readTheme':
        return send({ v, type: 'theme', req: message.req, theme: core.theme() });
      case 'readText':
        return readText(message.req, message.conversationId);
      case 'propose':
        return propose(message.id, message.action);
      case 'open':
        return open(message.conversationId);
      case 'key':
        return forwardKey(message.chord, message.conversationId, message.selectedIds);
    }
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
