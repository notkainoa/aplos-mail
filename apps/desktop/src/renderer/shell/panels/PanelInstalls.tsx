/**
 * Mounted once by the shell: gives the registry the commands of every panel that may load (each opens its panel), and opens the access sheet
 * for a panel of yours that has no grant yet (a coding agent just wrote `panels/<name>/`) or now asks for more.
 */
import { useEffect, useRef } from 'react';
import { openSheet, useSheet } from '../index';
import { useShellRegistry } from '../ShellRegistry';
import { mayLoad, nextToAsk, syncPanelCommands, usePanels, type InstalledPanel } from './installs';
import { runPanelCommand } from './open';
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
          run: () => runPanelCommand(panel, command.id),
        }),
      ),
  );
  return () => detach.forEach(stop => stop());
}

export function PanelInstalls(): null {
  const panels = usePanels();
  const { registry } = useShellRegistry();
  const sheet = useSheet();
  const synced = useRef<ReadonlySet<string>>(new Set());
  const asked = useRef(new Set<string>());
  useEffect(() => {
    synced.current = syncPanelCommands(registry, panels, synced.current);
    return attachPanelCommands(registry, panels);
  }, [registry, panels]);
  useEffect(() => {
    if (sheet) return;
    const next = nextToAsk(panels, asked.current);
    if (next) openSheet('panelAccess', { name: next.manifest.name });
  }, [panels, sheet]);
  return null;
}
