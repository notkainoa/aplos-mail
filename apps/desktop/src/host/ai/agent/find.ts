import { constants, promises as fs } from 'node:fs';
import { delimiter, join } from 'node:path';

/*
 * Finds the owner's own installed `claude` or `codex`. An app opened from the Dock gets a short PATH, so the usual
 * install folders are looked in too.
 */

export interface FindDeps {
  env: NodeJS.ProcessEnv;
  home: string;
  /** Absolute folders after PATH; tests pass `[]`. */
  extraDirs?: readonly string[];
}

const HOME_DIRS = ['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin', '.volta/bin'];
const SYSTEM_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];

async function executable(path: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path);
    if (!stat.isFile()) return false;
    await fs.access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function searchDirs(deps: FindDeps): string[] {
  const path = (deps.env.PATH ?? '').split(delimiter).filter(dir => dir.startsWith('/'));
  const home = HOME_DIRS.map(dir => join(deps.home, dir));
  return [...new Set([...path, ...home, ...(deps.extraDirs ?? SYSTEM_DIRS)])];
}

/** The first executable `name` in the search folders, or `null`. */
export async function findCli(name: string, deps: FindDeps): Promise<string | null> {
  for (const dir of searchDirs(deps)) {
    const candidate = join(dir, name);
    if (await executable(candidate)) return candidate;
  }
  return null;
}
