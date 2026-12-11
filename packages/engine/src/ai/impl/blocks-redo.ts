import type { CompiledBlocks } from '../../blocks/resolve';
import { contentHash } from '../../blocks/loader/hash';
import type { EngineServices } from '../../runtime/services';
import { BLOCKS_REDO_SOURCE } from '../module';
import { placeChanged, placingOf, type Placing } from './blocks-place';
import { currentSet, decideBlocks } from './decide-blocks';
import { slowDeps } from './decide-queue';
import { blocksRedo, type RedoReport, type SlowDeps } from './redo';

const NOTHING: RedoReport = { moved: 0, decided: 0, left: 0 };

/** A newer block change takes over: an older redo still draining asks and writes nothing more. */
function current(slow: SlowDeps | undefined, live: () => boolean): SlowDeps | undefined {
  if (!slow) return undefined;
  const item: SlowDeps['source']['item'] = (accountId, remoteThreadId) =>
    live() ? slow.source.item(accountId, remoteThreadId) : undefined;
  return { ...slow, source: { current: live, item } };
}

/** The loaded set's content, so saved work is resumed only for the blocks it was queued for. */
async function blocksKey(services: EngineServices) {
  const set = await currentSet(services);
  const files = set.blocks.map(b => `${b.source}:${b.path}:${b.hash}`).sort();
  return contentHash(files.join('\n'));
}

function redoOf(services: EngineServices, p: Placing, at: number, blocks: string) {
  const live = () => p.generation === at && !p.stopped;
  return blocksRedo({
    store: services.store,
    now: () => services.clock.now(),
    slow: current(slowDeps(services), live),
    blocks,
    onSaved: () => services.deadlines.changed(BLOCKS_REDO_SOURCE),
  });
}

/**
 * `services.blocksChanged` (RETHINK.md Part 3 item 33): new mail is placed by the new blocks, and every record they
 * change is redone, fixed fields at once and topics and brief facts over the queue's metered calls. What the daily
 * cap leaves is saved in the store and replaces any saved before (B6e).
 */
export async function redoForBlocks(
  services: EngineServices,
  compiled: CompiledBlocks,
): Promise<RedoReport> {
  const placed = placeChanged(services, compiled);
  if (!placed) return NOTHING;
  const blocks = await blocksKey(services);
  const { placing: p, at } = placed;
  if (p.generation !== at || p.stopped) return NOTHING;
  return redoOf(services, p, at, blocks).onBlocksChanged(compiled);
}

const resuming = new WeakMap<object, Promise<RedoReport>>();

async function resumeOnce(services: EngineServices): Promise<RedoReport> {
  const p = placingOf(services);
  const at = p.generation;
  if (p.stopped) return NOTHING;
  const [{ compiled }, blocks] = await Promise.all([decideBlocks(services), blocksKey(services)]);
  if (p.generation !== at || p.stopped) return NOTHING;
  return redoOf(services, p, at, blocks).resume(compiled);
}

/** The saved work, after the cap's day turns or at engine start; one resume at a time. */
export function resumeRedo(services: EngineServices): Promise<RedoReport> {
  const running = resuming.get(services.store);
  if (running) return running;
  const run = resumeOnce(services).finally(() => resuming.delete(services.store));
  resuming.set(services.store, run);
  return run;
}
