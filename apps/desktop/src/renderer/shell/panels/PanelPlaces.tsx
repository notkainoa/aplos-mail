/**
 * The sidebar's Panels group: every code panel that may load (ours, and yours once you added it), each opening its
 * panel in the pane. Nothing shows while there are none, and a revoked panel leaves the group. A conversation panel (the
 * reader) is left out: it opens only from a conversation.
 */
import { NavHead, Puck } from '../../ui/surfaces';
import type { PuckItem } from '../../ui/props';
import type { Screen } from '../index';
import { mayLoad, usePanels, type InstalledPanel } from './installs';
import { opensWithConversation, panelScreen, shownPanel } from './open';

const PANELS_HEAD_ID = 'sidebar-panels';

export function panelItems(panels: readonly InstalledPanel[]): PuckItem[] {
  return panels
    .filter(panel => mayLoad(panel) && !opensWithConversation(panel))
    .map(panel => ({
      id: panel.manifest.name,
      label: panel.manifest.title,
      icon: 'monitor',
    }));
}

export function PanelPlaces({
  screen,
  onNavigate,
}: {
  readonly screen: Screen;
  readonly onNavigate: (screen: Screen) => void;
}) {
  const panels = usePanels();
  const items = panelItems(panels);
  if (items.length === 0) return null;
  const select = (id: string) => {
    const panel = panels.find(p => p.manifest.name === id);
    if (panel) onNavigate(panelScreen(panel));
  };
  return (
    <>
      <NavHead label="Panels" id={PANELS_HEAD_ID} />
      <Puck
        kind="selection"
        role="navigation"
        label="Panels"
        items={items}
        selectedId={shownPanel(screen)}
        onSelect={select}
      />
    </>
  );
}
