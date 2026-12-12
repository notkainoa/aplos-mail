import assert from 'node:assert/strict';
import test from 'node:test';
import type { Frame } from '@aplos/contract';
import type { BlocksSnapshot } from '../screens/settings/blocks/source';
import { createBlocksSource, watchOutsideChanges } from './blocks-source';

const SNAPSHOT: BlocksSnapshot = {
  blocks: [
    {
      kind: 'section',
      name: 'needsYou',
      origin: 'ours',
      summary: 'Mail that asks you to act.',
      versions: 0,
    },
  ],
  broken: [],
};

function fakeClient() {
  const calls: { method: string; args: unknown }[] = [];
  const listeners = new Set<(frame: Frame) => void>();
  const answers: Record<string, unknown> = {
    'Blocks/read': SNAPSHOT,
    'Blocks/history': { versions: [{ id: 'v1', savedAt: 1 }] },
    'Blocks/reset': { ok: true, kept: 'v2' },
    'Blocks/restore': { ok: true },
    'Blocks/compare': { mine: 'a', ours: 'b' },
    'Blocks/keepMine': { ok: true },
  };
  const client = {
    call: (method: string, args: unknown) => {
      calls.push({ method, args });
      return Promise.resolve(answers[method]);
    },
    subscribe: (listener: (frame: Frame) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const push = (frame: Frame) => listeners.forEach(l => l(frame));
  return { client: client as never, calls, push, listeners };
}

test('each BlocksSource call is one Blocks/* call, and peek holds the last snapshot', async () => {
  const { client, calls } = fakeClient();
  const source = createBlocksSource(client);
  const ref = { kind: 'section', name: 'needsYou' } as const;
  assert.equal(source.peek?.(), undefined);
  assert.deepEqual(await source.read(), SNAPSHOT);
  assert.deepEqual(source.peek?.(), SNAPSHOT);
  assert.deepEqual(await source.history(ref), [{ id: 'v1', savedAt: 1 }]);
  assert.deepEqual(await source.reset(ref), { ok: true, kept: 'v2' });
  assert.deepEqual(await source.restore(ref, 'v2'), { ok: true });
  assert.deepEqual(await source.compare(ref), { mine: 'a', ours: 'b' });
  assert.deepEqual(await source.keepMine(ref), { ok: true });
  assert.deepEqual(
    calls.map(c => c.method),
    [
      'Blocks/read',
      'Blocks/history',
      'Blocks/reset',
      'Blocks/restore',
      'Blocks/compare',
      'Blocks/keepMine',
    ],
  );
  assert.deepEqual(calls[3]?.args, { ref, versionId: 'v2' });
});

test('subscribe gets each Blocks/changed snapshot, ignores other frames and stops on unsubscribe', () => {
  const { client, push, listeners } = fakeClient();
  const source = createBlocksSource(client);
  const seen: BlocksSnapshot[] = [];
  const stop = source.subscribe(s => seen.push(s));
  push({ frame: 'Blocks/changed', dbEpoch: 'e', seq: 1, snapshot: SNAPSHOT } as Frame);
  push({ frame: 'reset', dbEpoch: 'e', reason: 'restore' } as unknown as Frame);
  assert.deepEqual(seen, [SNAPSHOT]);
  assert.deepEqual(source.peek?.(), SNAPSHOT);
  stop();
  assert.equal(listeners.size, 0);
});

test('watchOutsideChanges passes on the outside changes a frame carries, and nothing for Aplos own writes', () => {
  const { client, push, listeners } = fakeClient();
  const seen: unknown[] = [];
  const stop = watchOutsideChanges(client, changes => seen.push(changes));
  const soccer = { kind: 'section', name: 'Soccer' } as const;
  const changes = [{ line: 'New section Soccer.', ref: soccer, undo: 'h1' }];
  push({ frame: 'Blocks/changed', dbEpoch: 'e', seq: 1, snapshot: SNAPSHOT } as Frame);
  push({ frame: 'Blocks/changed', dbEpoch: 'e', seq: 2, snapshot: SNAPSHOT, changes } as Frame);
  assert.deepEqual(seen, [changes]);
  stop();
  assert.equal(listeners.size, 0);
});
