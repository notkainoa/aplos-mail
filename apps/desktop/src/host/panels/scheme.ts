/**
 * The `aplos-panel://` scheme (RETHINK Part 3 items 13 and 30, tests/perf/wall-spike/RESULT.md): every code panel gets
 * its own origin, `aplos-panel://<name>/`, and a CSP that lets it load only its own files and reach nothing. Pure: no
 * Electron, so it runs under node:test.
 */
import { PanelName } from '@aplos/contract/panels/manifest';

export const PANEL_SCHEME = 'aplos-panel';

/** Privileges for `protocol.registerSchemesAsPrivileged`: an origin of its own, nothing more. */
export const PANEL_PRIVILEGES: Readonly<{ standard: true; secure: true }> = Object.freeze({
  standard: true,
  secure: true,
});

/** The panel's entry page, the only document a panel frame may navigate to. */
export const PANEL_ENTRY = 'index.html';

/** The panel name a URL's host names, or undefined when the URL is not on the scheme or the name is not allowed. */
export function panelNameOf(url: URL): string | undefined {
  if (url.protocol !== `${PANEL_SCHEME}:` || url.port || url.username || url.password)
    return undefined;
  return PanelName.safeParse(url.hostname).success ? url.hostname : undefined;
}

/** True only for exactly `aplos-panel://<name>/index.html`: no query, no fragment. */
export function isPanelDocumentUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const name = panelNameOf(url);
  return !!name && raw === `${PANEL_SCHEME}://${name}/${PANEL_ENTRY}`;
}

/** The response header sent with every file of panel `name`. */
export function panelCsp(name: string): string {
  const own = `${PANEL_SCHEME}://${name}`;
  return [
    "default-src 'none'",
    `script-src ${own}`,
    `style-src ${own}`,
    `img-src ${own} data:`,
    `font-src ${own}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}
