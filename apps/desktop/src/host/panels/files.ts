/**
 * Which file an `aplos-panel://<name>/<path>` request gets (RETHINK Part 3 items 13 and 28). The first root holding
 * `<name>/index.html` wins, so the owner's copy in the data folder replaces ours. A path never leaves its panel's
 * folder: `.` and `..` segments, dot files, encoded slashes and symlinks that point out are all the same 404.
 */
import { realpath, readFile, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { PANEL_ENTRY, panelCsp, panelNameOf } from './scheme';

export interface PanelFs {
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{ isFile(): boolean; size: number }>;
  readFile(path: string): Promise<Uint8Array>;
}

export interface PanelServed {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | null;
}

export const nodePanelFs: PanelFs = { realpath, stat, readFile };

/** The only file types served; anything else is a 404. */
const TYPES: ReadonlyMap<string, string> = new Map<string, string>([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
]);

/** A panel is small; a bigger file is refused rather than read. */
export const MAX_PANEL_FILE = 8 * 1024 * 1024;

function decoded(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** The path's segments under the panel folder, or undefined for any that could step out or hide. */
export function panelSegments(pathname: string): string[] | undefined {
  const raw = pathname.replace(/^\//, '');
  const parts = (raw === '' ? PANEL_ENTRY : raw).split('/').map(decoded);
  const bad = (part: string | undefined) =>
    !part || part.startsWith('.') || /[/\\\0]/.test(part) || part.includes(':');
  return parts.some(bad) ? undefined : (parts as string[]);
}

function headers(name: string, type?: string): Record<string, string> {
  return {
    'content-type': type ?? 'text/plain; charset=utf-8',
    'content-security-policy': panelCsp(name),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // CSP does not stop speculative DNS lookups (research/email-clients/gaps/electron-email-html-isolation.md).
    'x-dns-prefetch-control': 'off',
    'cache-control': 'no-store',
  };
}

const NOT_FOUND = (name: string): PanelServed => ({
  status: 404,
  headers: headers(name),
  body: null,
});

async function isFile(fs: PanelFs, path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Whether `child` stays strictly inside `root`. */
function withinRoot(child: string, root: string): boolean {
  const prefix = root.endsWith(sep) ? root : root + sep;
  return child.startsWith(prefix);
}

/** The first root that has the panel, as a real path strictly inside that root's real path. */
async function panelFolder(
  fs: PanelFs,
  roots: readonly string[],
  name: string,
): Promise<string | undefined> {
  for (const root of roots) {
    const realRoot = await fs.realpath(root).catch(() => undefined);
    if (!realRoot) continue;
    const realFolder = await fs.realpath(join(realRoot, name)).catch(() => undefined);
    if (!realFolder || !withinRoot(realFolder, realRoot)) continue;
    const entry = await insidePath(fs, realFolder, [PANEL_ENTRY]);
    if (entry && (await isFile(fs, entry))) return realFolder;
  }
  return undefined;
}

/** The real path of the file, only when it is inside `folder` (a symlink out is refused). */
async function insidePath(
  fs: PanelFs,
  folder: string,
  segments: string[],
): Promise<string | undefined> {
  const real = await fs.realpath(join(folder, ...segments)).catch(() => undefined);
  return real && real.startsWith(folder + sep) ? real : undefined;
}

/** What to answer for one request URL. Never throws: anything unexpected is the panel's 404, CSP included. */
export async function servePanelFile(
  raw: string,
  roots: readonly string[],
  fs: PanelFs = nodePanelFs,
): Promise<PanelServed> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return NOT_FOUND('none');
  }
  const name = panelNameOf(url);
  if (!name) return NOT_FOUND('none');
  const segments = panelSegments(url.pathname);
  const type = segments
    ? TYPES.get(extname(segments[segments.length - 1]).toLowerCase())
    : undefined;
  const folder = type ? await panelFolder(fs, roots, name) : undefined;
  const path = folder && segments ? await insidePath(fs, folder, segments) : undefined;
  if (!path || !type) return NOT_FOUND(name);
  const info = await fs.stat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_PANEL_FILE) return NOT_FOUND(name);
  const body = await fs.readFile(path).catch(() => undefined);
  return body ? { status: 200, headers: headers(name, type), body } : NOT_FOUND(name);
}
