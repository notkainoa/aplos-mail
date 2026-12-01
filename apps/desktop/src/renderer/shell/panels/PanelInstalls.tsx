/**
 * Mounted once by the shell: gives the registry the commands of every panel that may load, and opens the access sheet
 * for a panel of yours that has no grant yet (a coding agent just wrote `panels/<name>/`) or now asks for more.
 */
import { useEffect, useRef } from 'react';
import { openSheet, useSheet } from '../index';
import { useShellRegistry } from '../ShellRegistry';
import { nextToAsk, syncPanelCommands, usePanels } from './installs';

export function PanelInstalls(): null {
  const panels = usePanels();
  const { registry } = useShellRegistry();
  const sheet = useSheet();
  const synced = useRef<ReadonlySet<string>>(new Set());
  const asked = useRef(new Set<string>());
  useEffect(() => {
    synced.current = syncPanelCommands(registry, panels, synced.current);
  }, [registry, panels]);
  useEffect(() => {
    if (sheet) return;
    const next = nextToAsk(panels, asked.current);
    if (next) openSheet('panelAccess', { name: next.manifest.name });
  }, [panels, sheet]);
  return null;
}
