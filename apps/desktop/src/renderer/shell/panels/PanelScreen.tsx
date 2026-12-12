/**
 * A code panel in the pane: its frame, with the grant you gave it (ours load with what their manifest asks). When the
 * panel can no longer load (you revoked it, or its folder went away) the pane goes back to Home and the frame is gone.
 * Its send, forward or delete forever asks on the core's card, drawn above the frame.
 */
import { useEffect, useMemo } from 'react';
import { navigate } from '../index';
import { grantFor } from './grant';
import { usePanels } from './installs';
import { loadablePanel, opensWithConversation } from './open';
import { usePanelCore } from './core';
import { PanelFrame } from './PanelFrame';
import { PanelConfirm } from './PanelConfirm';
import { cancelAsks } from './confirm';

export function PanelScreen({ name }: { readonly name: string }) {
  const found = loadablePanel(usePanels(), name);
  const panel = found && !opensWithConversation(found) ? found : undefined;
  const key = panel ? JSON.stringify([panel.manifest, panel.grant]) : '';
  // Same manifest and grant, same frame: a fresh list from main must not reconnect a live panel.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => panel, [key]);
  const grant = useMemo(() => shown && (shown.grant ?? grantFor(shown.manifest)), [shown]);
  const title = shown?.manifest.title ?? name;
  const panelId = shown?.manifest.name ?? name;
  // Panels cannot create drafts yet, so ownedDrafts is omitted and core/wall refuse `send` with NOT_YET.
  const core = usePanelCore(key, title, grant ? { grant, panelId } : { panelId });
  useEffect(() => {
    if (!panel) navigate('home');
  }, [panel]);
  // A card the panel asked for answers no once its frame is gone.
  useEffect(() => () => cancelAsks(panelId), [key, panelId]);
  if (!panel || !shown || !grant) return null;
  return (
    <>
      <PanelFrame key={key} manifest={shown.manifest} grant={grant} core={core} />
      <PanelConfirm />
    </>
  );
}

export default PanelScreen;
