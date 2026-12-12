/**
 * The code panels in your data folder and what you granted each (RETHINK.md Part 3 items 14, 20, 27 and 28). A panel
 * is `panels/<name>/` with a `manifest.json`; your grants are kept beside them in `panels/.grants.json`, which no
 * panel can be served (dot files never are). A panel of yours loads only once you granted it; ours ship with the app and
 * need none. Node only, no Electron, so it runs under node:test and in both main and the engine's utility process.
 */
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PanelManifest, PanelName } from '@aplos/contract/panels/manifest';
import { PanelGrant } from '@aplos/contract/panels/protocol';
import type { PanelSource } from '../../shared/panel-install';
import {
  GRANTS_FILE,
  MANIFEST_FILE,
  MAX_GRANTS,
  MAX_MANIFEST,
  readJson,
  watchFolder,
} from './folder';

export { GRANTS_FILE, MANIFEST_FILE };

export interface PanelRecord {
  readonly manifest: PanelManifest;
  readonly source: PanelSource;
  readonly grant: PanelGrant | null;
  readonly asksMore: boolean;
}

/** A grant, and what the manifest asked for when you gave it. */
interface Kept {
  readonly grant: PanelGrant;
  readonly asked: PanelGrant;
}

export interface PanelStore {
  /** Yours first; ours only where you have no panel of that name. */
  list(): Promise<PanelRecord[]>;
  /** The one root `aplos-panel://<name>/` may be served from, or null when disallowed. */
  allowedRoot(name: string): Promise<string | null>;
  /** May `aplos-panel://<name>/` be served: one of ours, or one of yours you granted. */
  allowed(name: string): Promise<boolean>;
  /** Keeps the access sheet's answer. Refused when it is more than the manifest asks. */
  grant(name: string, grant: unknown): Promise<void>;
  /** Forgets the grant: the panel stops loading until you add it again. */
  revoke(name: string): Promise<void>;
  /**
   * Undo for the last Revoke of `name`: puts back the grant and what the manifest asked for then, so a request you had
   * not answered is still asked. `grant` is the one that Undo took back; refused when it is not the last revoked, or no
   * longer fits the manifest.
   */
  restore(name: string, grant: unknown): Promise<void>;
  /** Calls `changed` (debounced) when anything under your panels folder changes; returns a stop. */
  watch(changed: () => void): () => void;
}

/** Every valid manifest under `root`, by folder name; a folder whose manifest names another panel is skipped. */
export async function readManifests(root: string): Promise<Map<string, PanelManifest>> {
  const found = new Map<string, PanelManifest>();
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !PanelName.safeParse(entry.name).success) continue;
    const raw = await readJson(join(root, entry.name, MANIFEST_FILE), MAX_MANIFEST);
    const parsed = PanelManifest.safeParse(raw);
    if (parsed.success && parsed.data.name === entry.name) found.set(entry.name, parsed.data);
  }
  return found;
}

export async function readGrants(root: string): Promise<Map<string, Kept>> {
  const kept = new Map<string, Kept>();
  const raw = await readJson(join(root, GRANTS_FILE), MAX_GRANTS);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return kept;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const { grant, asked } = (value ?? {}) as Record<string, unknown>;
    const g = PanelGrant.safeParse(grant);
    const a = PanelGrant.safeParse(asked);
    if (PanelName.safeParse(name).success && g.success && a.success)
      kept.set(name, { grant: g.data, asked: a.data });
  }
  return kept;
}

const subset = <T>(some: readonly T[], all: readonly T[]) => some.every(item => all.includes(item));

/** `inner` asks for no more than `outer`: mail, depth and irreversible actions. */
export function within(inner: PanelGrant, outer: PanelGrant): boolean {
  const mail = outer.mail === 'all' || (inner.mail !== 'all' && subset(inner.mail, outer.mail));
  const depth = outer.depth === 'fullText' || inner.depth === 'record';
  return mail && depth && subset(inner.irreversible, outer.irreversible);
}

const sameGrant = (a: PanelGrant, b: PanelGrant) => within(a, b) && within(b, a);

const askOf = (manifest: PanelManifest): PanelGrant => ({
  mail: manifest.mail,
  depth: manifest.depth,
  irreversible: manifest.irreversible,
});

function recordOf(manifest: PanelManifest, source: PanelSource, kept?: Kept): PanelRecord {
  if (source === 'default') return { manifest, source, grant: null, asksMore: false };
  const grant = kept && within(kept.grant, askOf(manifest)) ? kept.grant : null;
  const asksMore = !!grant && !!kept && !within(askOf(manifest), kept.asked);
  return { manifest, source, grant, asksMore };
}

async function writeGrants(root: string, kept: ReadonlyMap<string, Kept>): Promise<void> {
  await mkdir(root, { recursive: true });
  const file = join(root, GRANTS_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  const text = `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`;
  try {
    await writeFile(temp, text, { encoding: 'utf8', flush: true });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export interface PanelStoreOptions {
  /** `<data folder>/panels`: read, watched, and where grants are kept. */
  user: string;
  /** Ours, beside the app: only ever read. */
  defaults?: string;
  /** The watcher's debounce. */
  delayMs?: number;
}

export function openPanelStore(options: PanelStoreOptions): PanelStore {
  const { user, defaults } = options;
  let queue: Promise<unknown> = Promise.resolve();
  const revoked = new Map<string, Kept>();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };
  async function list(): Promise<PanelRecord[]> {
    const [mine, ours, kept] = await Promise.all([
      readManifests(user),
      defaults ? readManifests(defaults) : new Map<string, PanelManifest>(),
      readGrants(user),
    ]);
    const records = [...mine].map(([name, manifest]) => recordOf(manifest, 'user', kept.get(name)));
    for (const [name, manifest] of ours)
      if (!mine.has(name)) records.push(recordOf(manifest, 'default'));
    return records.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }
  async function allowedRoot(name: string): Promise<string | null> {
    if (!PanelName.safeParse(name).success) return null;
    const record = (await list()).find(r => r.manifest.name === name);
    if (!record) return null;
    if (record.source === 'user') return record.grant !== null ? user : null;
    return defaults ?? null;
  }
  return {
    list,
    allowedRoot,
    async allowed(name) {
      return (await allowedRoot(name)) !== null;
    },
    grant: (name, grant) =>
      serial(async () => {
        if (!PanelName.safeParse(name).success) throw new Error('Invalid panel name.');
        const manifest = (await readManifests(user)).get(name);
        const parsed = PanelGrant.safeParse(grant);
        if (!manifest || !parsed.success || !within(parsed.data, askOf(manifest)))
          throw new Error('That is more than the panel asks for.');
        const kept = await readGrants(user);
        kept.set(name, { grant: parsed.data, asked: askOf(manifest) });
        revoked.delete(name);
        await writeGrants(user, kept);
      }),
    revoke: name =>
      serial(async () => {
        if (!PanelName.safeParse(name).success) throw new Error('Invalid panel name.');
        const kept = await readGrants(user);
        const before = kept.get(name);
        if (!before) return;
        kept.delete(name);
        await writeGrants(user, kept);
        revoked.set(name, before);
      }),
    restore: (name, grant) =>
      serial(async () => {
        if (!PanelName.safeParse(name).success) throw new Error('Invalid panel name.');
        const before = revoked.get(name);
        const undone = PanelGrant.safeParse(grant);
        const same = !!before && undone.success && sameGrant(undone.data, before.grant);
        const manifest = (await readManifests(user)).get(name);
        if (!before || !same || !manifest || !within(before.grant, askOf(manifest)))
          throw new Error('There is no grant to put back.');
        const kept = await readGrants(user);
        kept.set(name, before);
        await writeGrants(user, kept);
        revoked.delete(name);
      }),
    watch: changed => watchFolder(user, changed, options.delayMs ?? 150),
  };
}
