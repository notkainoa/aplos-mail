import { PanelManifest } from '@aplos/contract/panels/manifest';

/**
 * Manifest for the Check my work panel (RETHINK.md Part 1 item 9, Part 3 items 13, 14 and 19).
 * Sees all mail at record depth only — email bodies always open in the core's safe frame — and declares no
 * irreversible actions because every correction is undoable.
 */
export const CHECK_PANEL_MANIFEST: PanelManifest = PanelManifest.parse({
  name: 'check',
  title: 'Check my work',
  mail: 'all',
  depth: 'record',
  commands: [
    { id: 'next', label: 'Next item', keys: ['j', 'ArrowDown'], contexts: ['list'] },
    { id: 'prev', label: 'Previous item', keys: ['k', 'ArrowUp'], contexts: ['list'] },
    { id: 'open', label: 'Open conversation', keys: ['Enter', 'o'], contexts: ['list'] },
    { id: 'fix', label: 'Correct this decision', keys: ['Space'], contexts: ['list'] },
    { id: 'showOnHome', label: 'Show on Home', keys: ['h'], contexts: ['list'] },
    { id: 'showFull', label: 'Show full email', keys: ['f'], contexts: ['list'] },
    { id: 'looksRight', label: 'Looks right', keys: ['e'], contexts: ['list'] },
  ],
  irreversible: [],
});
