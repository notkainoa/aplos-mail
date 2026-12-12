import type { PanelManifest } from '@aplos/contract/panels/manifest';
import manifest from './manifest.json';

/**
 * Our own Home as a panel (RETHINK.md Part 3 item 14): all mail, record only, nothing it can't undo. The list keys
 * come from the core's keys file; these are the commands Home adds for the palette. `manifest.json` is the source, as
 * the build ships it beside the panel for main's panel store.
 */
export const HOME_PANEL_MANIFEST = manifest as PanelManifest;
