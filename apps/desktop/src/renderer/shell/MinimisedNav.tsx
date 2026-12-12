/**
 * The minimised sidebar (DESIGN 7.1, setting "Sidebar minimised"): a ☰ button top-left that opens a menu with the same
 * places and code panels, the current one checked. Navigation never moves into the pane header.
 */
import { useId, useRef, useState } from 'react';
import { Button } from '../ui/buttons-keys';
import { Menu } from '../ui/surfaces';
import { useMenuActive } from './menu-active';
import type { MenuEntry } from '../ui/props';
import {
  FOOTER_PLACES,
  MAIL_PLACES,
  topPlaces,
  currentPlace,
  type Place,
  type PlaceId,
} from './nav';
import { selectPlace } from './Sidebar';
import { useSettingsSection, type Screen } from './index';
import { usePanels, type InstalledPanel } from './panels/installs';
import { panelItems } from './panels/PanelPlaces';
import { panelScreen, shownPanel } from './panels/open';

function entryFor(place: Place, count: number | undefined): MenuEntry {
  return {
    kind: 'item',
    id: place.id,
    label: place.label,
    icon: place.icon,
    commandId: place.commandId,
    aside: count === undefined ? undefined : String(count),
  };
}

const PANEL_PREFIX = 'panel:';

/** The menu row id of a code panel; never a place id. */
export function panelEntryId(name: string): string {
  return `${PANEL_PREFIX}${name}`;
}

function panelEntries(panels: readonly InstalledPanel[]): MenuEntry[] {
  const rows = panelItems(panels).map((item): MenuEntry => ({
    kind: 'item',
    id: panelEntryId(item.id),
    label: item.label,
    icon: item.icon,
  }));
  return rows.length === 0 ? [] : [{ kind: 'separator' }, ...rows];
}

/** The menu's rows: the three sidebar groups, then the panels that may load, with a separator between groups. */
export function minimisedEntries(
  counts: Readonly<Partial<Record<PlaceId, number>>>,
  panels: readonly InstalledPanel[] = [],
  aiActive = true,
): MenuEntry[] {
  const groups: readonly (readonly Place[])[] = [topPlaces(aiActive), MAIL_PLACES, FOOTER_PLACES];
  const places = groups.flatMap((group, index): MenuEntry[] => {
    const rows = group.map(place => entryFor(place, counts[place.id]));
    return index === 0 ? rows : [{ kind: 'separator' }, ...rows];
  });
  return [...places, ...panelEntries(panels)];
}

/** Opens what a menu row names: a code panel, or a place. */
export function selectMinimised(
  id: string,
  panels: readonly InstalledPanel[],
  onNavigate: (screen: Screen) => void,
): void {
  if (!id.startsWith(PANEL_PREFIX)) return selectPlace(id as PlaceId, onNavigate);
  const panel = panels.find(p => panelEntryId(p.manifest.name) === id);
  if (panel) onNavigate(panelScreen(panel));
}

function checkedEntry(screen: Screen, section: ReturnType<typeof useSettingsSection>) {
  const panel = shownPanel(screen);
  if (panel !== null) return panelEntryId(panel);
  return currentPlace(screen, section) ?? undefined;
}

/** Props for `MinimisedNav`. */
export interface MinimisedNavProps {
  readonly screen: Screen;
  readonly counts: Readonly<Partial<Record<PlaceId, number>>>;
  readonly onNavigate: (screen: Screen) => void;
  /** False when AI sorting is inactive: renames the Home entry to Inbox. */
  readonly aiActive?: boolean;
}

export function MinimisedNav({ screen, counts, onNavigate, aiActive = true }: MinimisedNavProps) {
  const section = useSettingsSection();
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const panels = usePanels();
  const entries = minimisedEntries(counts, panels, aiActive);
  const active = useMenuActive(entries);
  const close = () => {
    active.reset();
    setAnchor(null);
  };
  return (
    <div className="aplos-rail" data-region="sidebar">
      <Button
        variant="icon"
        size="sm"
        icon="menu"
        label="Menu"
        commandId="app.sidebar"
        pressed={anchor !== null}
        popup={{ kind: 'menu', expanded: anchor !== null, controls: menuId }}
        ref={trigger}
        onPress={() => setAnchor(trigger.current)}
      />
      <Menu
        open={anchor !== null}
        anchor={anchor}
        label="Places"
        entries={entries}
        activeId={active.activeId}
        onActiveChange={active.onActiveChange}
        checkedId={checkedEntry(screen, section)}
        onSelect={id => {
          close();
          selectMinimised(id, panels, onNavigate);
        }}
        onClose={close}
      />
    </div>
  );
}
