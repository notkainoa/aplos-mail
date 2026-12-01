/**
 * The `aplos-panel://` handler main installs (RETHINK Part 3 item 30). Electron types only: the session is handed in,
 * so this runs under node:test with a fake. The scheme itself is registered with the mail scheme in one call
 * (`main/mail-protocol.ts`), because Electron takes `registerSchemesAsPrivileged` once.
 */
import type { Session } from 'electron';
import { nodePanelFs, servePanelFile, type PanelFs } from './files';
import { PANEL_SCHEME, panelCsp } from './scheme';

export interface PanelHandlerDeps {
  /** Where panels live, first wins: the owner's data folder, then ours. */
  roots: () => readonly string[];
  fs?: PanelFs;
}

/** GET only; every answer, 404 and 405 included, carries the panel CSP. */
export function createPanelHandler(
  deps: PanelHandlerDeps,
): (request: Request) => Promise<Response> {
  return async request => {
    if (request.method !== 'GET')
      return new Response(null, {
        status: 405,
        headers: { allow: 'GET', 'content-security-policy': panelCsp('none') },
      });
    const served = await servePanelFile(request.url, deps.roots(), deps.fs ?? nodePanelFs);
    const body = served.body ? new Uint8Array(served.body) : null;
    return new Response(body, { status: served.status, headers: served.headers });
  };
}

const installed = new WeakSet<object>();

/** Installs the handler on `ses` once; a second call is a no-op and returns false. */
export function installPanelProtocol(
  ses: Pick<Session, 'protocol'>,
  roots: () => readonly string[],
): boolean {
  if (installed.has(ses)) return false;
  installed.add(ses);
  ses.protocol.handle(PANEL_SCHEME, createPanelHandler({ roots }));
  return true;
}
