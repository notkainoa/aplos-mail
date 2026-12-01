/**
 * The default reader's manifest (RETHINK.md Part 3 items 13 and 14). It asks for the full text, as the default reader
 * may read the plain text of what it shows; the email itself is still the core's to draw in its safe frame (`open`),
 * so the panel never holds the HTML. Its commands join the palette as
 * `reader.<id>`; the corrections have no default keys (⌥↑ and ⌥↓ are the core's lane moves, which the panel runs).
 */
import type { PanelManifest } from '@aplos/contract/panels/manifest';

export const READER_PANEL_NAME = 'reader';

export const READER_PANEL_MANIFEST: PanelManifest = {
  name: READER_PANEL_NAME,
  title: 'Reader',
  mail: 'all',
  depth: 'fullText',
  commands: [
    { id: 'seeFull', label: 'See full email', contexts: ['reader'] },
    { id: 'showAsLine', label: 'Show as a line', contexts: ['reader'] },
    { id: 'showAsBrief', label: 'Show as a brief', contexts: ['reader'] },
    { id: 'showInFull', label: 'Show in full', contexts: ['reader'] },
    { id: 'dontShow', label: 'Don’t show it', contexts: ['reader'] },
    { id: 'retry', label: 'Try again', contexts: ['reader'] },
  ],
  irreversible: [],
};
