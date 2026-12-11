import type { CompiledBlocks } from '../../blocks/resolve';
import type { EngineServices } from '../../runtime/services';
import { useFactsPlacement } from '../record';
import { decideBlocks } from './decide-blocks';
import { factsPlacement } from './place-fixed';

/*
 * New mail placed by the blocks' fixed fields as it is written (RETHINK.md Part 3 item 33). One engine runs per
 * process; the plain facts' placement is the latest blocks that engine loaded. Loaded at start, so it imports nothing
 * of the jobs runner (`ingest-preimpl.test.ts`).
 */

export interface Placing {
  generation: number;
  stopped: boolean;
  release?: () => void;
}

const placings = new WeakMap<object, Placing>();

export function placingOf(services: EngineServices) {
  let p = placings.get(services.store);
  if (!p) placings.set(services.store, (p = { generation: 0, stopped: false }));
  return p;
}

function place(services: EngineServices, p: Placing, compiled: CompiledBlocks) {
  p.release?.();
  p.release = useFactsPlacement(factsPlacement(compiled, services));
}

/** At start: the blocks the engine opens with place new mail until the first change. */
export async function placeWithBlocks(services: EngineServices) {
  const p = placingOf(services);
  p.stopped = false;
  const at = p.generation;
  const { compiled } = await decideBlocks(services);
  if (p.generation === at && !p.stopped) place(services, p, compiled);
}

/** A block change: new mail is placed by `compiled`; undefined once the engine stopped. */
export function placeChanged(services: EngineServices, compiled: CompiledBlocks) {
  const p = placingOf(services);
  if (p.stopped) return undefined;
  p.generation += 1;
  place(services, p, compiled);
  return { placing: p, at: p.generation };
}

export function stopBlocks(services: EngineServices) {
  const p = placingOf(services);
  p.stopped = true;
  p.generation += 1;
  p.release?.();
  p.release = undefined;
}
