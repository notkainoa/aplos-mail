/**
 * The `aplos-panel://` handler main installs (RETHINK Part 3 item 30). Electron types only: the session is handed in,
 * so this runs under node:test with a fake. The scheme itself is registered with the mail scheme in one call
 * (`main/mail-protocol.ts`), because Electron takes `registerSchemesAsPrivileged` once.
 */
import type { Session } from 'electron';
import { nodePanelFs, servePanelFile, type PanelFs } from './files';
import { PANEL_SCHEME, panelCsp, panelNameOf } from './scheme';

export type PanelHandlerDeps =
  | {
      /** Single store-resolved root for each panel (`user` for granted user panel, `defaults` for default, or null). */
      readonly allowedRoot: (name: string) => Promise<string | null>;
      readonly fs?: PanelFs;
    }
  | {
      /** Direct root list for standalone file-serving tests (no grant resolution). */
      readonly roots: () => readonly string[];
      readonly fs?: PanelFs;
    };

function nameIn(raw: string): string | undefined {
  try {
    return panelNameOf(new URL(raw));
  } catch {
    return undefined;
  }
}

async function resolveRoots(
  deps: PanelHandlerDeps,
  url: string,
): Promise<readonly string[] | null> {
  if ('allowedRoot' in deps) {
    const name = nameIn(url);
    if (!name) return null;
    const root = await deps.allowedRoot(name).catch(() => null);
    return root ? [root] : null;
  }
  return deps.roots();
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
    const roots = await resolveRoots(deps, request.url);
    if (!roots)
      return new Response(null, {
        status: 404,
        headers: { 'content-security-policy': panelCsp('none'), 'cache-control': 'no-store' },
      });
    const served = await servePanelFile(request.url, roots, deps.fs ?? nodePanelFs);
    const body = served.body ? new Uint8Array(served.body) : null;
    return new Response(body, { status: served.status, headers: served.headers });
  };
}

const installed = new WeakSet<object>();

/** Installs the handler on `ses` once; a second call is a no-op and returns false. */
export function installPanelProtocol(
  ses: Pick<Session, 'protocol'>,
  allowedRoot: (name: string) => Promise<string | null>,
): boolean {
  if (installed.has(ses)) return false;
  installed.add(ses);
  ses.protocol.handle(PANEL_SCHEME, createPanelHandler({ allowedRoot }));
  return true;
}
