/**
 * Main's side of installing a panel (RETHINK.md Part 3 items 14, 20 and 27): the core page lists your panels, keeps the
 * access sheet's answer, revokes a grant and puts a revoked one back (Undo) over four channels, and hears of every change under the panels folder (a
 * coding agent writing `panels/<name>/`). Only the app's own page may call. Electron types only, so it runs under
 * node:test with fakes.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { PanelName } from '@aplos/contract/panels/manifest';
import {
  PANEL_GRANT_CHANNEL,
  PANEL_RESTORE_CHANNEL,
  PANEL_REVOKE_CHANNEL,
  PANELS_LIST_CHANNEL,
  type PanelInstalls,
} from '../../shared/panel-install';
import type { PanelStore } from './store';

export interface PanelInstallDeps {
  readonly ipcMain: Pick<IpcMain, 'handle'>;
  readonly store: PanelStore;
  /** The caller is the app's own page (its main frame), never a panel or a letter. */
  trusted(event: IpcMainInvokeEvent): boolean;
  /** Sends the panels to every window's page. */
  broadcast(installs: PanelInstalls): void;
}

/** Handles the four channels and watches the folder; returns a stop for the watcher. */
export function attachPanelInstalls(deps: PanelInstallDeps): () => void {
  const installs = async (): Promise<PanelInstalls> => ({ panels: await deps.store.list() });
  const guard = (event: IpcMainInvokeEvent) => {
    if (!deps.trusted(event)) throw new Error('Untrusted application window.');
  };
  const changed = async () => {
    const now = await installs();
    deps.broadcast(now);
    return now;
  };
  const panelName = (name: unknown): string => {
    const parsed = PanelName.safeParse(name);
    if (!parsed.success) throw new Error('Invalid panel name.');
    return parsed.data;
  };
  deps.ipcMain.handle(PANELS_LIST_CHANNEL, async event => {
    guard(event);
    return installs();
  });
  deps.ipcMain.handle(PANEL_GRANT_CHANNEL, async (event, name: unknown, grant: unknown) => {
    guard(event);
    await deps.store.grant(panelName(name), grant);
    return changed();
  });
  deps.ipcMain.handle(PANEL_REVOKE_CHANNEL, async (event, name: unknown) => {
    guard(event);
    await deps.store.revoke(panelName(name));
    return changed();
  });
  deps.ipcMain.handle(PANEL_RESTORE_CHANNEL, async (event, name: unknown, grant: unknown) => {
    guard(event);
    await deps.store.restore(panelName(name), grant);
    return changed();
  });
  return deps.store.watch(() => void changed().catch(() => undefined));
}
