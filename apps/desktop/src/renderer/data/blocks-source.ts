/**
 * Settings → Blocks over the engine: `BlocksSource` (S5) on the contract's `Blocks/*` methods and the `Blocks/changed`
 * frame. `peek()` is the last snapshot read or pushed, so Settings draws at once on a second visit.
 */
import type { BlockRef, BlocksSnapshot, BlocksSource } from '../screens/settings/blocks/source';
import type { DataClient } from './client';

/** A block file changed outside Aplos: its plain line and, when it can be undone, the version that puts it back. */
export interface OutsideBlockChange {
  readonly line: string;
  readonly ref?: BlockRef;
  readonly undo?: string;
  readonly problem?: boolean;
}

/** Calls `onChanges` with the outside changes each `Blocks/changed` frame carries; returns the unsubscribe. */
export function watchOutsideChanges(
  client: Pick<DataClient, 'subscribe'>,
  onChanges: (changes: readonly OutsideBlockChange[]) => void,
): () => void {
  return client.subscribe(frame => {
    if (frame.frame === 'Blocks/changed' && frame.changes?.length) onChanges(frame.changes);
  });
}

export function createBlocksSource(client: Pick<DataClient, 'call' | 'subscribe'>): BlocksSource {
  let last: BlocksSnapshot | undefined;
  const keep = (snapshot: BlocksSnapshot) => {
    last = snapshot;
    return snapshot;
  };
  return {
    read: async () => keep(await client.call('Blocks/read', {})),
    peek: () => last,
    subscribe(onChange) {
      return client.subscribe(frame => {
        if (frame.frame === 'Blocks/changed') onChange(keep(frame.snapshot));
      });
    },
    history: async ref => (await client.call('Blocks/history', { ref })).versions,
    reset: ref => client.call('Blocks/reset', { ref }),
    restore: (ref, versionId) => client.call('Blocks/restore', { ref, versionId }),
    compare: ref => client.call('Blocks/compare', { ref }),
    keepMine: ref => client.call('Blocks/keepMine', { ref }),
  };
}
