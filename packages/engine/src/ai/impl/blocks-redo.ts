import type { CompiledBlocks } from '../../blocks/resolve';
import type { EngineServices } from '../../runtime/services';
import { placeChanged, type Placing } from './blocks-place';
import { slowDeps } from './decide-queue';
import { blocksRedo, type RedoReport, type SlowDeps } from './redo';

/** A newer block change takes over: an older redo still draining asks and writes nothing more. */
function current(slow: SlowDeps | undefined, p: Placing, at: number): SlowDeps | undefined {
  if (!slow) return undefined;
  const live = () => p.generation === at && !p.stopped;
  const item: SlowDeps['source']['item'] = (accountId, remoteThreadId) =>
    live() ? slow.source.item(accountId, remoteThreadId) : undefined;
  return { ...slow, source: { current: live, item } };
}

/**
 * `services.blocksChanged` (RETHINK.md Part 3 item 33): new mail is placed by the new blocks, and every record they
 * change is redone, fixed fields at once and topics and brief facts over the queue's metered calls.
 */
export function redoForBlocks(
  services: EngineServices,
  compiled: CompiledBlocks,
): Promise<RedoReport> {
  const placed = placeChanged(services, compiled);
  if (!placed) return Promise.resolve({ moved: 0, decided: 0, left: 0 });
  const slow = current(slowDeps(services), placed.placing, placed.at);
  const now = () => services.clock.now();
  return blocksRedo({ store: services.store, now, slow }).onBlocksChanged(compiled);
}
