// The keys the core takes before a code panel ever sees them (RETHINK Part 3 item 30; contract `RESERVED_CHORDS`):
// Esc, Cmd+K and Ctrl+K. Main's `before-input-event` relay (`host/panels/keys.ts`) cancels them in a focused panel
// frame and sends one narrow message; preload (`main/preload.ts`) checks it again and delivers it. No import, no
// Electron: main and the renderer both read this file.

export const PANEL_CHORDS = ['escape', 'meta+k', 'ctrl+k'] as const;

export type PanelChord = (typeof PANEL_CHORDS)[number];

/** The IPC channel main sends on and preload listens on. */
export const PANEL_KEY_CHANNEL = 'aplos:panel-key';

/** The event type preload hands to `window.aplos.subscribe` listeners. */
export const PANEL_KEY_EVENT = 'panel-key';

/** The one message that crosses: a reserved chord and nothing else. */
export interface PanelKeyMessage {
  chord: PanelChord;
}

/** The parts of Electron's `Input` the relay reads. */
export interface PanelInput {
  type: string;
  key: string;
  shift: boolean;
  control: boolean;
  alt: boolean;
  meta: boolean;
  isComposing: boolean;
}

const CHORDS: ReadonlySet<string> = new Set(PANEL_CHORDS);

export function isPanelChord(value: unknown): value is PanelChord {
  return typeof value === 'string' && CHORDS.has(value);
}

/** The reserved chord one keydown makes, or null. Repeats count: a held Esc is still the core's. */
export function panelChordOfInput(input: PanelInput): PanelChord | null {
  if (input.type !== 'keyDown' || input.isComposing) return null;
  if (input.key === 'Escape') return input.control || input.meta ? null : 'escape';
  if (input.alt || input.shift || input.key.toLowerCase() !== 'k') return null;
  if (input.meta && !input.control) return 'meta+k';
  if (input.control && !input.meta) return 'ctrl+k';
  return null;
}

/** A received message as a `PanelKeyMessage`, or null: a plain object whose only own key is a data property `chord`. */
export function parsePanelKeyMessage(value: unknown): PanelKeyMessage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return null;
  const names = Reflect.ownKeys(value);
  if (names.length !== 1 || names[0] !== 'chord') return null;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'chord');
  if (!descriptor || !('value' in descriptor)) return null;
  return isPanelChord(descriptor.value) ? { chord: descriptor.value } : null;
}

/** The event preload delivers for a received message, or null when it is not exactly a `PanelKeyMessage`. */
export function panelKeyEvent(
  value: unknown,
): { type: typeof PANEL_KEY_EVENT; payload: PanelKeyMessage } | null {
  const message = parsePanelKeyMessage(value);
  return message ? { type: PANEL_KEY_EVENT, payload: message } : null;
}
