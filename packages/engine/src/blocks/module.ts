/**
 * Lane `eng-blocks`' module (seam 1): Settings blocks in the running engine (RETHINK.md Part 3 items 15 to 28). The
 * host hands it your block folder; the loader, its checks and our bundled defaults load on first use (`live/`), so the
 * core holds only this. Every compiled change goes to the record's `blocksChanged` hook and every change on disk
 * reaches Settings as a `Blocks/changed` frame, with the line and Undo of each change made outside Aplos. The sidebar agent's block tool and the decider read the running loader
 * through `services.blocks` themselves.
 */
import type { CommitExtension } from '../store/port';
import type { EngineServices, LaneModule } from '../runtime/services';
import type { CommandRegistry } from './check/commands';
import type { BlockFiles } from './loader/files';
import type { CompiledBlocks } from './resolve/compile';
import type { BlocksService } from './live/service';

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

async function openService(services: EngineServices, folders: BlockFolders) {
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
      services.blocksChanged?.onBlocksChanged(compiled).catch(() => undefined);
    },
  });
  return service;
}

export function createModule(services: EngineServices): LaneModule {
  let opened: Promise<BlocksService> | undefined;
  let stopped = false;
  const open = () => {
    const folders = services.blockFiles;
    if (!folders || stopped) return Promise.resolve(undefined);
    opened ??= openService(services, folders).catch(error => {
      opened = undefined;
      throw error;
    });
    return opened;
  };
  return {
    services: { blocks: { open } },
    // Opened at start, so a change made while Settings is closed still reaches the record.
    start() {
      open().catch(() => undefined);
    },
    async stop() {
      stopped = true;
      const service = await opened?.catch(() => undefined);
      await service?.close();
    },
  };
}
