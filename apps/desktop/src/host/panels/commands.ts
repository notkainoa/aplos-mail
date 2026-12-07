/**
 * The commands your panels declare, for the keys check (RETHINK.md Part 3 item 19): each joins the core's as
 * `<panel>.<id>`, so a keys file that binds one loads, and one bound to a missing command is still skipped. Only a panel
 * you granted counts, and only while that grant still fits what its manifest asks, as main checks it before loading
 * the panel. Runs in the engine's utility
 * process beside the block files, so it reads the folder with plain checks and no contract schemas.
 */
import { join } from 'node:path';
import { CORE_COMMANDS, type CommandEntry } from '@aplos/engine/blocks/loader';
import {
  GRANTS_FILE,
  MANIFEST_FILE,
  MAX_GRANTS,
  MAX_MANIFEST,
  readJson,
  watchFolder,
} from './folder';

const CORE_IDS = new Set(CORE_COMMANDS.map(entry => entry.id));
const NAME = /^[a-z][a-zA-Z0-9-]*$/;
const COMMAND_ID = /^[a-z][a-zA-Z0-9]*$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const strings = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) && value.every(item => typeof item === 'string') ? value : undefined;

const subset = (some: readonly string[], all: readonly string[]) =>
  some.every(item => all.includes(item));

/** The grant asks for no more than the manifest does now: the store's `within`, with plain checks. */
export function grantFits(grant: unknown, manifest: Record<string, unknown>): boolean {
  if (!isRecord(grant)) return false;
  const asked = strings(manifest.mail);
  const wanted = strings(grant.mail);
  const mail =
    manifest.mail === 'all'
      ? grant.mail === 'all' || !!wanted
      : !!asked && !!wanted && subset(wanted, asked);
  const depth =
    grant.depth === 'record' || (grant.depth === 'fullText' && manifest.depth === 'fullText');
  const actions = strings(grant.irreversible);
  const allowed = strings(manifest.irreversible);
  return mail && depth && !!actions && !!allowed && subset(actions, allowed);
}

function entryOf(panel: string, raw: unknown): CommandEntry | undefined {
  if (!isRecord(raw)) return undefined;
  const { id, label, contexts } = raw;
  if (typeof id !== 'string' || !COMMAND_ID.test(id) || id.length > 64) return undefined;
  if (typeof label !== 'string' || label.length === 0 || label.length > 80) return undefined;
  const named = Array.isArray(contexts) ? contexts.filter(c => typeof c === 'string') : [];
  return {
    id: `${panel}.${id}`,
    label,
    contexts: (named.length > 0 ? named : ['global']) as CommandEntry['contexts'],
  };
}

/** The commands of every panel under `root` you granted. Absent contexts mean wherever the panel shows: `global`. */
export async function grantedPanelCommands(root: string): Promise<CommandEntry[]> {
  const grants = await readJson(join(root, GRANTS_FILE), MAX_GRANTS);
  if (!isRecord(grants)) return [];
  const names = Object.keys(grants).filter(name => NAME.test(name) && isRecord(grants[name]));
  const entries: CommandEntry[] = [];
  for (const name of names.sort()) {
    const manifest = await readJson(join(root, name, MANIFEST_FILE), MAX_MANIFEST);
    if (!isRecord(manifest) || manifest.name !== name || !Array.isArray(manifest.commands))
      continue;
    if (!grantFits((grants[name] as Record<string, unknown>).grant, manifest)) continue;
    for (const command of manifest.commands.slice(0, 100)) {
      const entry = entryOf(name, command);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

export interface LivePanelCommands {
  /** The core's commands and your panels', kept current: hand it to the loader as `commands`. */
  readonly commands: ReadonlyMap<string, CommandEntry>;
  refresh(): Promise<void>;
  /** Refreshes now and on every change under the panels folder, then calls `changed`; returns a stop. */
  watch(changed: () => void): () => void;
}

export function livePanelCommands(
  root: string,
  options: { delayMs?: number } = {},
): LivePanelCommands {
  const commands = new Map(CORE_COMMANDS.map(entry => [entry.id, entry]));
  async function refresh() {
    const entries = await grantedPanelCommands(root);
    for (const id of [...commands.keys()]) if (!CORE_IDS.has(id)) commands.delete(id);
    for (const entry of entries) if (!commands.has(entry.id)) commands.set(entry.id, entry);
  }
  return {
    commands,
    refresh,
    watch(changed) {
      let stopped = false;
      const run = () =>
        void refresh().then(
          () => {
            if (!stopped) changed();
          },
          () => undefined,
        );
      run();
      const stop = watchFolder(root, run, options.delayMs ?? 150);
      return () => {
        stopped = true;
        stop();
      };
    },
  };
}
