/**
 * Lane `eng-blocks`' module (seam 1): Settings blocks in the running engine (RETHINK.md Part 3 items 15 to 28). The
 * host hands it your block folder; the loader, its checks and our bundled defaults load on first use (`live/`), so the
 * core holds only this. Every compiled change goes to the record's `blocksChanged` hook and every change on disk
 * reaches Settings as a `Blocks/changed` frame, with the line and Undo of each change made outside Aplos. The sidebar agent's block tool and the decider read the running loader
 * through `services.blocks` themselves.
 */
import type { CommitExtension } from '../store/port';
import type { Receipt } from '@aplos/contract';
import type { EngineServices, LaneModule } from '../runtime/services';
import type { CommandRegistry } from './check/commands';
import type { BlockFiles } from './loader/files';
import type { CompiledBlocks } from './resolve/compile';
import type { BlocksService } from './live/service';
import type { NotifyTarget, RuleReport } from './rules-run/run';

/** The host's block folders: yours (read, written, watched) and ours, read-only. */
export interface BlockFolders {
  user: BlockFiles;
  /** Absent: the defaults bundled with the engine (`blocks/defaults/`). */
  defaults?: BlockFiles;
  /** Every command a keys file may name. Absent: the core registry. */
  commands?: CommandRegistry;
}

/** The record's hook (Job 4 Part C): its lane sets `services.blocksChanged` and redoes what the new blocks change. */
export interface BlocksChanged {
  onBlocksChanged(compiled: CompiledBlocks): Promise<unknown>;
}

export interface BlocksHub {
  /** The running blocks, opened on first use; undefined when the host gave no block folder. */
  open(): Promise<BlocksService | undefined>;
  /** The conversations a commit placed: their matching rules run once the blocks are compiled (`rules-run/`). */
  recordsTouched(conversationIds: readonly string[]): void;
  /** Once every rule run asked for so far is done: what the recent ones did, refused and skipped. */
  rulesSettled(): Promise<readonly RuleReport[]>;
  /** Undoes one action a rule did, as `Operation/undo` does yours; "notify me" clears its row. */
  undoRule(args: { opId: string; undoOpId: string }): Promise<Receipt>;
}

declare module '../runtime/services' {
  interface EngineServices {
    /** Host port: the block folders. Absent: `Blocks/*` answer `unavailable`. */
    blockFiles?: BlockFolders;
    /** Set by the record's lane; absent, a compiled change goes nowhere. */
    blocksChanged?: BlocksChanged;
    blocks?: BlocksHub;
  }
}

export const lane = 'eng-blocks';

export const extensions: readonly CommitExtension[] = [];

/** `appearance.theme` from the settings document, read like `Later/presets` reads `ui.calendar.weekStart`. */
function chosenTheme(services: EngineServices): string | null {
  const row = services.store.read(q =>
    q.get<{ name: string | null }>(
      "SELECT json_extract(data, '$.appearance.theme') AS name FROM settings WHERE id = 1",
    ),
  );
  return typeof row?.name === 'string' && row.name !== '' ? row.name : null;
}

async function openService(
  services: EngineServices,
  folders: BlockFolders,
  compiledTo: (compiled: CompiledBlocks, initial?: boolean) => void,
) {
  const live = await import('./live/service');
  const defaults = folders.defaults ?? (await import('./live/defaults')).bundledDefaults();
  const service = await live.openBlocksService({
    user: folders.user,
    defaults,
    clock: services.clock,
    commands: folders.commands,
    chosenTheme: () => chosenTheme(services),
    onSnapshot: (snapshot, outside) =>
      services.frames.emit({
        frame: 'Blocks/changed',
        snapshot,
        ...(outside.length ? { changes: [...outside] } : {}),
      }),
    onCompiled: compiled => {
      compiledTo(compiled);
      services.blocksChanged?.onBlocksChanged(compiled).catch(() => undefined);
    },
  });
  const [{ loadedBlocks }, { compileBlocks }] = await Promise.all([
    import('./live/compiled'),
    import('./resolve/compile'),
  ]);
  compiledTo(compileBlocks(loadedBlocks(service.loader.current())), true);
  return service;
}

/** How many recent rule reports `rulesSettled` keeps. */
const REPORTS_KEPT = 20;

/** The rules' side: conversations wait for the compiled blocks, then run one batch at a time, in order. */
function ruleQueue(services: EngineServices, isStopped: () => boolean) {
  let compiled: CompiledBlocks | undefined;
  const waiting = new Set<string>();
  const reports: RuleReport[] = [];
  const notified = new Map<string, NotifyTarget>();
  let chain: Promise<unknown> = Promise.resolve();
  const runner = () => import('./rules-run/run');
  const batch = async () => {
    if (!compiled || !waiting.size || isStopped()) return;
    const ids = [...waiting];
    waiting.clear();
    const report = (await runner()).runRules(services, compiled, ids);
    for (const done of report.done) if (done.notify) notified.set(done.opId, done.notify);
    reports.push(report);
    reports.splice(0, Math.max(0, reports.length - REPORTS_KEPT));
  };
  const drain = () => {
    chain = chain.then(batch).catch(() => undefined);
  };
  return {
    /** `initial`: the blocks the loader opened with, unless a change already came in after them. */
    compiled(next: CompiledBlocks, initial?: boolean) {
      if (initial && compiled) return;
      compiled = next;
      drain();
    },
    touched(ids: readonly string[]) {
      if (!services.blockFiles || isStopped()) return;
      for (const id of ids) waiting.add(id);
      drain();
    },
    async settled() {
      let seen: Promise<unknown>;
      do {
        seen = chain;
        await seen;
      } while (seen !== chain);
      return [...reports];
    },
    async undo(args: { opId: string; undoOpId: string }) {
      return (await runner()).undoRule(services, args, notified.get(args.opId));
    },
  };
}

export function createModule(services: EngineServices): LaneModule {
  let opened: Promise<BlocksService> | undefined;
  let stopped = false;
  const rules = ruleQueue(services, () => stopped);
  const open = () => {
    const folders = services.blockFiles;
    if (!folders || stopped) return Promise.resolve(undefined);
    opened ??= openService(services, folders, rules.compiled).catch(error => {
      opened = undefined;
      throw error;
    });
    return opened;
  };
  const blocks: BlocksHub = {
    open,
    recordsTouched: rules.touched,
    rulesSettled: rules.settled,
    undoRule: rules.undo,
  };
  return {
    services: { blocks },
    // Opened at start, so a change made while Settings is closed still reaches the record.
    start() {
      open().catch(() => undefined);
    },
    async stop() {
      stopped = true;
      await rules.settled();
      const service = await opened?.catch(() => undefined);
      await service?.close();
    },
  };
}
