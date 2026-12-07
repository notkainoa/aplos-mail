/**
 * A code panel in the pane: its frame, with the grant you gave it (ours load with what their manifest asks). When the
 * panel can no longer load (you revoked it, or its folder went away) the pane goes back to Home and the frame is gone.
 */
import { useEffect, useMemo } from 'react';
import { navigate } from '../index';
import { grantFor } from './grant';
import { usePanels } from './installs';
import { loadablePanel } from './open';
import { usePanelCore } from './core';
import { PanelFrame } from './PanelFrame';

export function PanelScreen({ name }: { readonly name: string }) {
  const panel = loadablePanel(usePanels(), name);
  const key = panel ? JSON.stringify([panel.manifest, panel.grant]) : '';
  // Same manifest and grant, same frame: a fresh list from main must not reconnect a live panel.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => panel, [key]);
  const grant = useMemo(() => shown && (shown.grant ?? grantFor(shown.manifest)), [shown]);
  const core = usePanelCore(key);
  useEffect(() => {
    if (!panel) navigate('home');
  }, [panel]);
  if (!panel || !shown || !grant) return null;
  return <PanelFrame key={key} manifest={shown.manifest} grant={grant} core={core} />;
}

export default PanelScreen;
