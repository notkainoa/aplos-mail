/**
 * Where a panel loads and what walls it in (RETHINK Part 3 item 30, tests/perf/wall-spike/RESULT.md): its own
 * `aplos-panel://<name>/` origin, a frame sandboxed to scripts only (no same-origin, forms, popups, top navigation or
 * downloads), and a CSP that lets it load only its own files and reach nothing. Main serves `panels/<name>/**` on the
 * scheme with the CSP header (`host/panels/scheme.ts`); the core page allows the scheme in `frame-src`.
 */
import { PanelName } from '@aplos/contract/panels/manifest';

export const PANEL_SCHEME = 'aplos-panel';

/** Scripts only: the frame's origin stays opaque, so it can never reach the core's DOM, storage or bridge. */
export const PANEL_SANDBOX = 'allow-scripts';

export function panelOrigin(name: string): string {
  return `${PANEL_SCHEME}://${name}`;
}

/** The panel's entry page, or undefined for a name the contract does not allow. */
export function panelUrl(name: string): string | undefined {
  return PanelName.safeParse(name).success ? `${panelOrigin(name)}/index.html` : undefined;
}

/** The one message that hands the panel its port; the protocol itself runs on the port. */
export const PANEL_PORT_MESSAGE = 'aplos-panel-port';
