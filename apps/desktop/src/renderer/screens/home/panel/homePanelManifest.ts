import type { PanelManifest } from '@aplos/contract/panels/manifest';

/**
 * Our own Home as a panel (RETHINK.md Part 3 item 14): all mail, record only, nothing it can't undo. The list keys
 * come from the core's keys file; these are the commands Home adds for the palette.
 */
export const HOME_PANEL_MANIFEST: PanelManifest = {
  name: 'home',
  title: 'Home',
  mail: 'all',
  depth: 'record',
  commands: [
    { id: 'nextSection', label: 'Next section', keys: ['Tab'], contexts: ['list'] },
    { id: 'previousSection', label: 'Previous section', keys: ['shift+Tab'], contexts: ['list'] },
    { id: 'clearSelection', label: 'Clear selection', keys: [], contexts: ['list'] },
  ],
  irreversible: [],
};
