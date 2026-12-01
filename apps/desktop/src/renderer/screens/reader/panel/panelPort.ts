/**
 * The panel page's side of the handshake: the host (shell/panels/PanelFrame.tsx) posts one message carrying the
 * port on every load of the frame, and the protocol runs on that port from then on.
 */
import { PANEL_PORT_MESSAGE } from '../../../shell/panels/frame';

export interface PortEvent {
  readonly data: unknown;
  readonly source: unknown;
  readonly ports: readonly MessagePort[];
}

/** The page the panel runs in: a window, or a stand-in in tests. */
export interface PanelWindow {
  readonly parent: unknown;
  addEventListener(type: 'message', listener: (event: PortEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: PortEvent) => void): void;
}

/** Calls `take` with the port the page's parent hands over, once; returns a stop. */
export function onPanelPort(page: PanelWindow, take: (port: MessagePort) => void): () => void {
  const listener = (event: PortEvent) => {
    const port = event.ports[0];
    if (event.data !== PANEL_PORT_MESSAGE || event.source !== page.parent || !port) return;
    page.removeEventListener('message', listener);
    take(port);
  };
  page.addEventListener('message', listener);
  return () => page.removeEventListener('message', listener);
}
