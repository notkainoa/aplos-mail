/**
 * A stand-in core for tests and previews, until the panel host lands on next. It answers the reader over a
 * MessageChannel the way protocol.ts says the core does: `init` with the keys DESIGN.md §8 gives the reader, the
 * record for `readConversation`, and `confirmed` or `refused` for each proposal. It never sends the email's body:
 * `open` is reported to `onOpen`, where a preview draws the core's MailFrame.
 */
import { PAPER_COLOR_TOKENS, type PaperColorToken } from '@aplos/contract/panels/kit';
import {
  PANEL_PROTOCOL_VERSION,
  PanelToCore,
  type CoreToPanel,
  type PanelAction,
  type PanelKeys,
  type PanelRecord,
} from '@aplos/contract/panels/protocol';

const v = PANEL_PROTOCOL_VERSION;

/** Without colours from the page, each colour is just its custom property (tests have no stylesheet). */
const COLORS = Object.fromEntries(
  PAPER_COLOR_TOKENS.map(token => [token, `var(${token})`]),
) as Record<PaperColorToken, string>;

const LIST_KEYS: readonly (readonly [string, string])[] = [
  ['j', 'list.down'],
  ['ArrowDown', 'list.down'],
  ['k', 'list.up'],
  ['ArrowUp', 'list.up'],
  ['Space', 'mail.suggested'],
  ['e', 'mail.done'],
  ['l', 'mail.later'],
  ['d', 'mail.setDate'],
  ['b', 'mail.bookmark'],
  ['u', 'mail.toggleRead'],
  ['#', 'mail.trash'],
  ['r', 'mail.reply'],
  ['shift+r', 'mail.replyAll'],
  ['f', 'mail.forward'],
  ['.', 'list.more'],
  ['i', 'mail.why'],
  ['alt+ArrowUp', 'mail.laneUp'],
  ['alt+ArrowDown', 'mail.laneDown'],
];

const READER_KEYS: readonly (readonly [string, string])[] = [
  ['ArrowRight', 'mail.done'],
  ['ArrowLeft', 'mail.later'],
  ['j', 'reader.nextThread'],
  ['k', 'reader.previousThread'],
  ['ArrowDown', 'reader.nextMessage'],
  ['ArrowUp', 'reader.previousMessage'],
  ['o', 'reader.expand'],
  ['meta+f', 'reader.find'],
];

/** The reader's bindings from DESIGN.md §8, as the core would resolve them from the keys file. */
export const READER_DEFAULT_KEYS: PanelKeys = {
  bindings: [
    ...READER_KEYS.map(([chord, command]) => ({ context: 'reader', chord, command })),
    ...LIST_KEYS.map(([chord, command]) => ({ context: 'list', chord, command })),
  ],
};

export interface FakeHostOptions {
  readonly records: readonly PanelRecord[];
  /** The plain reason to refuse a proposal with, or null to confirm it. */
  readonly refuse?: (action: PanelAction) => string | null;
  readonly scheme?: 'light' | 'night';
  /** The theme's colours, as the core reads them from the user's theme file. */
  readonly colors?: Readonly<Record<PaperColorToken, string>>;
  readonly onOpen?: (conversationId: string) => void;
  readonly onKey?: (chord: string) => void;
}

export interface FakeHost {
  /** Every message the panel sent, checked against the contract. */
  readonly received: PanelToCore[];
  /** Messages the panel sent that the contract rejects. */
  readonly rejected: unknown[];
  send(message: CoreToPanel): void;
  close(): void;
}

interface HostPort {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  start?(): void;
  close?(): void;
}

function answer(message: PanelToCore, options: FakeHostOptions): CoreToPanel | null {
  switch (message.type) {
    case 'hello':
      return {
        v,
        type: 'init',
        grant: { mail: 'all', depth: 'record', irreversible: [] },
        keys: READER_DEFAULT_KEYS,
        theme: { scheme: options.scheme ?? 'light', colors: options.colors ?? COLORS },
        density: 'comfortable',
      };
    case 'readConversation':
      return conversation(message.req, message.conversationId, options);
    case 'propose':
      return verdict(message.id, options.refuse?.(message.action) ?? null);
    case 'open':
      options.onOpen?.(message.conversationId);
      return null;
    case 'key':
      options.onKey?.(message.chord);
      return null;
    default:
      return null;
  }
}

function conversation(req: string, id: string, options: FakeHostOptions): CoreToPanel {
  const record = options.records.find(r => r.conversationId === id);
  if (!record) return { v, type: 'readRefused', req, reason: 'This conversation is gone.' };
  return { v, type: 'conversation', req, record };
}

function verdict(id: string, reason: string | null): CoreToPanel {
  return reason ? { v, type: 'refused', id, reason } : { v, type: 'confirmed', id };
}

/** Serves `port` (the core's end of a MessageChannel). */
export function createFakeHost(port: HostPort, options: FakeHostOptions): FakeHost {
  const received: PanelToCore[] = [];
  const rejected: unknown[] = [];
  const send = (message: CoreToPanel) => port.postMessage(message);
  port.addEventListener('message', event => {
    const parsed = PanelToCore.safeParse(event.data);
    if (!parsed.success) {
      rejected.push(event.data);
      return;
    }
    received.push(parsed.data);
    const reply = answer(parsed.data, options);
    if (reply) send(reply);
  });
  port.start?.();
  return { received, rejected, send, close: () => port.close?.() };
}
