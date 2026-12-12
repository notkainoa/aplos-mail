/**
 * Mounted once by the shell: gives the registry the commands of every panel that may load (each opens its panel), and opens the access sheet
 * for a panel of yours that has no grant yet (a coding agent just wrote `panels/<name>/`) or now asks for more.
 */
import { useEffect, useRef } from 'react';
import { openSheet, useSheet } from '../index';
import { useShellRegistry } from '../ShellRegistry';
import { mayLoad, nextToAsk, syncPanelCommands, usePanels, type InstalledPanel } from './installs';
import { opensWithConversation, panelShowing, runPanelCommand } from './open';
import type { Registry } from '../../commands';

/** Every command of a panel that may load runs from the palette or a key: it opens the panel first when it is not showing. */
export function attachPanelCommands(
  registry: Pick<Registry, 'attach' | 'get'>,
  panels: readonly InstalledPanel[],
): () => void {
  const detach = panels.filter(mayLoad).flatMap(panel =>
    panel.manifest.commands
      .filter(command => registry.get(`${panel.manifest.name}.${command.id}`) !== undefined)
      .map(command =>
        registry.attach(`${panel.manifest.name}.${command.id}`, {
          ...(opensWithConversation(panel) ? { when: () => panelShowing(panel) } : {}),
          run: () => runPanelCommand(panel, command.id),
        }),
      ),
  );
  return () => detach.forEach(stop => stop());
}

/** Registers each loadable panel's commands and runs them; a panel whose commands were refused (an id the core has) gets none. */
export function connectPanelCommands(
  registry: Pick<Registry, 'attach' | 'get' | 'setPanelCommands'>,
  panels: readonly InstalledPanel[],
  before: ReadonlySet<string>,
): { readonly synced: Set<string>; readonly detach: () => void } {
  const synced = syncPanelCommands(registry, panels, before);
  const registered = panels.filter(panel => synced.has(panel.manifest.name));
  return { synced, detach: attachPanelCommands(registry, registered) };
}

export function PanelInstalls(): null {
  const panels = usePanels();
  const { registry } = useShellRegistry();
  const sheet = useSheet();
  const synced = useRef<ReadonlySet<string>>(new Set());
  const asked = useRef(new Set<string>());
  useEffect(() => {
    const connected = connectPanelCommands(registry, panels, synced.current);
    synced.current = connected.synced;
    return connected.detach;
  }, [registry, panels]);
  useEffect(() => {
    if (sheet) return;
    const next = nextToAsk(panels, asked.current);
    if (next) openSheet('panelAccess', { name: next.manifest.name });
  }, [panels, sheet]);
  return null;
}
