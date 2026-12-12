/**
 * Installing a code panel (RETHINK.md Part 3 items 14, 20 and 27). Main tells the core page which panels are in the
 * data folder and what you granted each; the page keeps the access sheet's answer, or revokes a grant, through main.
 * Nothing here trusts the page or main: preload checks every message's shape, and the page checks each manifest and
 * grant again with the contract's schemas. The preload half takes Electron's two objects, so it runs under node:test.
 */

export const PANELS_CHANNEL = 'aplos:panels';
export const PANELS_LIST_CHANNEL = 'aplos:panels-list';
export const PANEL_GRANT_CHANNEL = 'aplos:panel-grant';
export const PANEL_REVOKE_CHANNEL = 'aplos:panel-revoke';
export const PANEL_RESTORE_CHANNEL = 'aplos:panel-restore';
/** The page's `window.aplosPanels`. */
export const PANEL_INSTALLS_KEY = 'aplosPanels';

export type PanelSource = 'user' | 'default';

export interface InstalledPanel {
  /** The manifest main read from `panels/<name>/manifest.json`. */
  readonly manifest: unknown;
  /** Yours, from the data folder, or ours, shipped with the app (ours need no grant). */
  readonly source: PanelSource;
  /** What you granted on the access sheet; null until you press Yes. */
  readonly grant: unknown;
  /** The manifest asks for more than it did when you granted it, so the sheet asks again. */
  readonly asksMore: boolean;
}

export interface PanelInstalls {
  readonly panels: readonly InstalledPanel[];
}

export interface PanelInstallBridge {
  list(): Promise<PanelInstalls>;
  grant(name: string, grant: unknown): Promise<PanelInstalls>;
  revoke(name: string): Promise<PanelInstalls>;
  /** Undo for Revoke: main puts back what it kept, only when `grant` is the one it last revoked. */
  restore(name: string, grant: unknown): Promise<PanelInstalls>;
  subscribe(listener: (installs: PanelInstalls) => void): () => void;
}

declare global {
  interface Window {
    aplosPanels?: PanelInstallBridge;
  }
}

const MAX_PANELS = 200;

function panelOf(raw: unknown): InstalledPanel | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { manifest, source, grant, asksMore } = raw as Record<string, unknown>;
  if (source !== 'user' && source !== 'default') return undefined;
  if (typeof asksMore !== 'boolean' || !manifest || typeof manifest !== 'object') return undefined;
  return { manifest, source, grant: grant ?? null, asksMore };
}

/** The installs main sent, or null for anything else. */
export function installsOf(message: unknown): PanelInstalls | null {
  const panels = (message as { panels?: unknown } | null)?.panels;
  if (!Array.isArray(panels) || panels.length > MAX_PANELS) return null;
  const checked = panels.map(panelOf);
  return checked.every(panel => panel !== undefined) ? { panels: checked } : null;
}

export interface PreloadElectron {
  readonly contextBridge: { exposeInMainWorld(key: string, api: unknown): void };
  readonly ipcRenderer: {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
    on(channel: string, listener: (event: unknown, message: unknown) => void): unknown;
  };
}

/** Preload's half: `window.aplosPanels`, five calls over five channels and nothing else. */
export function exposePanelInstalls({ contextBridge, ipcRenderer }: PreloadElectron): void {
  const listeners = new Set<(installs: PanelInstalls) => void>();
  ipcRenderer.on(PANELS_CHANNEL, (_event, message) => {
    const installs = installsOf(message);
    if (installs) for (const listener of listeners) listener(installs);
  });
  const answer = async (reply: Promise<unknown>): Promise<PanelInstalls> => {
    const installs = installsOf(await reply);
    if (!installs) throw new Error('Aplos could not read its panels.');
    return installs;
  };
  const bridge: PanelInstallBridge = {
    list: () => answer(ipcRenderer.invoke(PANELS_LIST_CHANNEL)),
    grant: (name, grant) => answer(ipcRenderer.invoke(PANEL_GRANT_CHANNEL, String(name), grant)),
    revoke: name => answer(ipcRenderer.invoke(PANEL_REVOKE_CHANNEL, String(name))),
    restore: (name, grant) =>
      answer(ipcRenderer.invoke(PANEL_RESTORE_CHANNEL, String(name), grant)),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  contextBridge.exposeInMainWorld(PANEL_INSTALLS_KEY, bridge);
}
