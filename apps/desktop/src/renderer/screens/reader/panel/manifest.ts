/**
 * The default reader's manifest (`manifest.json`) (RETHINK.md Part 3 items 13 and 14). It asks for the full text, as the default reader
 * may read the plain text of what it shows; the email itself is still the core's to draw in its safe frame (`open`),
 * so the panel never holds the HTML. Its commands join the palette as
 * `reader.<id>`; the corrections have no default keys (⌥↑ and ⌥↓ are the core's lane moves, which the panel runs).
 */
import type { PanelManifest } from '@aplos/contract/panels/manifest';
import manifest from './manifest.json';

export const READER_PANEL_NAME = 'reader';

/** `manifest.json` is the source, as the build ships it for main's panel store; the build test parses it. */
export const READER_PANEL_MANIFEST = manifest as PanelManifest;
