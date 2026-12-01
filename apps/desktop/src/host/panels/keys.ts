/**
 * Main's key gate for code panels (RETHINK Part 3 item 30; the wall spike's `core.mjs`). A keydown inside the
 * out-of-process panel frame never reaches the core's page, so `before-input-event`, which fires first, takes Esc,
 * Cmd+K and Ctrl+K: it cancels them, so the panel never sees them, and sends the chord to the window's renderer. Keys
 * on the core's own page are left to the page, which catches them itself. Electron types only.
 */
import type { WebContents } from 'electron';
import {
  PANEL_KEY_CHANNEL,
  panelChordOfInput,
  parsePanelKeyMessage,
  type PanelInput,
  type PanelKeyMessage,
} from '../../shared/panel-keys';
import { panelNameOf } from './scheme';

export interface PanelRelayFrame {
  url: string;
  parent?: unknown;
}

/** The part of an app window's `WebContents` the gate reads and writes. */
export interface PanelRelayContents {
  isDestroyed(): boolean;
  readonly mainFrame: unknown;
  readonly focusedFrame: PanelRelayFrame | null;
  send(channel: string, message: PanelKeyMessage): void;
}

/** True when focus is in a panel frame embedded directly in the window's page. */
function panelFrameFocused(contents: PanelRelayContents): boolean {
  let frame: PanelRelayFrame | null;
  try {
    frame = contents.focusedFrame;
  } catch {
    return false;
  }
  if (!frame || frame === contents.mainFrame || frame.parent !== contents.mainFrame) return false;
  try {
    return !!panelNameOf(new URL(frame.url));
  } catch {
    return false;
  }
}

/** Cancels and relays one reserved chord typed in a panel frame. Returns whether it did. */
export function relayPanelKey(
  contents: PanelRelayContents,
  input: PanelInput,
  event: { preventDefault(): void },
): boolean {
  if (contents.isDestroyed()) return false;
  const chord = panelChordOfInput(input);
  if (!chord || !panelFrameFocused(contents)) return false;
  event.preventDefault();
  const message = parsePanelKeyMessage({ chord });
  if (message) contents.send(PANEL_KEY_CHANNEL, message);
  return true;
}

export function attachPanelKeyRelay(contents: WebContents): void {
  contents.on('before-input-event', (event, input) => {
    relayPanelKey(contents, input, event);
  });
}
