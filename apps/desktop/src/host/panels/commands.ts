/**
 * The commands your panels declare, for the keys check (RETHINK.md Part 3 item 19): each joins the core's as
 * `<panel>.<id>`, so a keys file that binds one loads, and one bound to a missing command is still skipped. Only a panel
 * you granted counts (main checks every grant against its manifest before keeping it). Runs in the engine's utility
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
