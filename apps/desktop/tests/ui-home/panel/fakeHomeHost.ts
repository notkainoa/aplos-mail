// A small fake core for Home's tests and stories, until the real panel host lands on next. It speaks the panel
// protocol (every message it gets must parse as PanelToCore), serves the four sections in pages, confirms or refuses
// proposals, and runs Z as Undo the way the core's Undo line would.
import {
  CoreToPanel,
  PANEL_PROTOCOL_VERSION,
  PanelToCore,
  type PanelAction,
  type PanelKeys,
  type PanelRecord,
  type PanelTheme,
} from '@aplos/contract/panels/protocol';

const v = PANEL_PROTOCOL_VERSION;

/** The list and Home bindings of DESIGN.md §8, as the core's keys file resolves them for Home. */
export const FAKE_KEYS: PanelKeys = {
  bindings: [
    ['list', 'j', 'list.down'],
    ['list', 'ArrowDown', 'list.down'],
    ['list', 'k', 'list.up'],
    ['list', 'ArrowUp', 'list.up'],
    ['list', 'Enter', 'mail.open'],
    ['list', 'o', 'mail.open'],
    ['list', 'Space', 'mail.suggested'],
    ['list', 'e', 'mail.done'],
    ['list', 'l', 'mail.later'],
    ['list', 'd', 'mail.setDate'],
    ['list', 'b', 'mail.bookmark'],
    ['list', 'u', 'mail.toggleRead'],
    ['list', '#', 'mail.trash'],
    ['list', 'r', 'mail.reply'],
    ['list', 'shift+r', 'mail.replyAll'],
    ['list', 'f', 'mail.forward'],
    ['list', 'x', 'list.select'],
    ['list', 'shift+x', 'list.selectRange'],
    ['list', 'meta+a', 'list.selectAll'],
    ['list', '.', 'list.more'],
    ['list', 'i', 'mail.why'],
    ['list', 'alt+ArrowDown', 'mail.laneDown'],
    ['list', 'alt+ArrowUp', 'mail.laneUp'],
    ['list', 'Tab', 'home.nextSection'],
    ['list', 'shift+Tab', 'home.previousSection'],
    ['list', 's', 'home.oneByOne'],
    ['home', 'ArrowRight', 'mail.done'],
    ['home', 'ArrowLeft', 'mail.later'],
    ['global', 'z', 'global.undo'],
  ].map(([context, chord, command]) => ({ context, chord, command })),
};

export interface FakeHomeHostOptions {
  readonly records: readonly PanelRecord[];
  readonly theme: PanelTheme;
  readonly density?: 'roomy' | 'comfortable' | 'compact';
  /** A reason to refuse this proposal with, or null to confirm it. */
  readonly refuse?: (action: PanelAction) => string | null;
  /** A reason to refuse reading this section with, or null to serve it. */
  readonly refuseRead?: (section: string) => string | null;
}

export interface FakeHomeHost {
  receive(message: unknown): void;
  send(message: CoreToPanel): void;
  readonly received: PanelToCore[];
  readonly records: Map<string, PanelRecord>;
  /** What Undo would bring back, newest last. */
  readonly undo: PanelRecord[];
  setRefuse(refuse: FakeHomeHostOptions['refuse']): void;
}

/** `deliver` hands a message to the panel (directly in tests, over a MessagePort in stories). */
export function createFakeHomeHost(
  options: FakeHomeHostOptions,
  deliver: (message: CoreToPanel) => void,
): FakeHomeHost {
  const records = new Map(options.records.map(record => [record.conversationId, record]));
  const received: PanelToCore[] = [];
  const undo: PanelRecord[] = [];
  let refuse = options.refuse;

  function send(message: CoreToPanel): void {
    deliver(CoreToPanel.parse(message));
  }

  function section(name: string): PanelRecord[] {
    return [...records.values()].filter(record => record.section === name);
  }

  function readSection(req: string, name: string, after: string | undefined, limit: number): void {
    const reason = options.refuseRead?.(name) ?? null;
    if (reason) return send({ v, type: 'readRefused', req, reason });
    const all = section(name);
    const start = after ? Number(after) : 0;
    const page = all.slice(start, start + limit);
    const next = start + limit < all.length ? String(start + limit) : undefined;
    send({ v, type: 'section', req, section: name, records: page, ...(next ? { next } : {}) });
  }

  function apply(action: PanelAction): void {
    if (!('conversationId' in action)) return;
    const record = records.get(action.conversationId);
    if (!record) return;
    if (action.op === 'done' || action.op === 'later' || action.op === 'trash') {
      records.delete(action.conversationId);
      if (action.op === 'done') undo.push(record);
    } else if (action.op === 'read') {
      records.set(record.conversationId, {
        ...record,
        headers: { ...record.headers, unread: !action.read },
      });
    } else if (action.op === 'correct' && action.section) {
      records.set(record.conversationId, { ...record, section: action.section });
    }
  }

  function propose(id: string, action: PanelAction): void {
    const reason = refuse?.(action) ?? null;
    if (reason) return send({ v, type: 'refused', id, reason });
    apply(action);
    send({ v, type: 'confirmed', id });
  }

  function runUndo(): void {
    const record = undo.pop();
    if (!record) return;
    records.set(record.conversationId, record);
    send({ v, type: 'changed', changes: [{ change: 'added', record }] });
  }

  function receive(raw: unknown): void {
    const message = PanelToCore.parse(raw);
    received.push(message);
    switch (message.type) {
      case 'hello':
        return send({
          v,
          type: 'init',
          grant: { mail: 'all', depth: 'record', irreversible: [] },
          keys: FAKE_KEYS,
          theme: options.theme,
          density: options.density ?? 'comfortable',
        });
      case 'readSection':
        return readSection(message.req, message.section, message.after, message.limit);
      case 'propose':
        return propose(message.id, message.action);
      case 'key':
        if (message.chord === 'z') runUndo();
        return;
      default:
        return;
    }
  }

  return {
    receive,
    send,
    received,
    records,
    undo,
    setRefuse(next) {
      refuse = next;
    },
  };
}
