import { contextBridge, ipcRenderer } from 'electron';
import { nativeMethodNames, type Bridge, type Listener } from '../shared/native-bridge';
import { exposeEngineBridge } from '../host/transports/port';
import { createEventHub } from '../shared/event-hub';
import { MAIL_KEY_CHANNEL, mailKeyEvent } from '../shared/mail-keys';
import { PANEL_KEY_CHANNEL, panelKeyEvent } from '../shared/panel-keys';
import { exposePanelInstalls } from '../shared/panel-install';

const allowed = new Set<string>(nativeMethodNames);
const hub = createEventHub();
ipcRenderer.on('aplos:event', (_event: Electron.IpcRendererEvent, event: Parameters<Listener>[0]) =>
  hub.emit(event),
);
// A key main relayed from the sealed mail frame: one narrow message, validated again here, anything else dropped.
// Never queued: a key nobody is listening for is stale.
ipcRenderer.on(MAIL_KEY_CHANNEL, (_event: Electron.IpcRendererEvent, message: unknown) => {
  const event = mailKeyEvent(message);
  if (event) hub.deliver(event);
});
// Esc, Cmd+K or Ctrl+K main took from a panel frame (host/panels/keys.ts): checked again here, never queued.
ipcRenderer.on(PANEL_KEY_CHANNEL, (_event: Electron.IpcRendererEvent, message: unknown) => {
  const event = panelKeyEvent(message);
  if (event) hub.deliver(event);
});
const bridge: Bridge = {
  invoke: async <T>(method: string, payload?: unknown): Promise<T> => {
    if (!allowed.has(method)) throw new Error('Unsupported application method.');
    return ipcRenderer.invoke('aplos:invoke', method, payload) as Promise<T>;
  },
  subscribe: (listener: Listener, options?: { only?: readonly string[] }) =>
    hub.subscribe(listener, options),
};
contextBridge.exposeInMainWorld('aplos', bridge);
// Your code panels and their grants (shared/panel-install.ts): list, grant, revoke, and main's changes.
exposePanelInstalls({ contextBridge, ipcRenderer });

// ---- The real engine's direct port (the default engine, contract-4) ---------------------------------------------
// Only when main passed `ENGINE_PORT_ARG` (the real path): the default path exposes nothing and listens on nothing new.
// The bridge itself lives in host/transports/port.ts, where it runs under node:test with fakes.
exposeEngineBridge({ contextBridge, ipcRenderer }, process.argv);
