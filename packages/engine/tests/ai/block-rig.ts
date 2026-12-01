import { after } from 'node:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlockToolDeps } from '../../src/ai/impl/block-tool/tool';
import { openBlockLoader } from '../../src/blocks/loader';
import { nodeBlockFiles } from '../blocks/node-files';

/** The real block loader over a temp data folder and a temp folder of our defaults, for the agent's write tests. */
export interface BlockRig {
  deps: BlockToolDeps;
  /** Whether your data folder holds `path` (`sections/soccer.json`). */
  has(path: string): boolean;
}

const closers: (() => void | Promise<void>)[] = [];
after(async () => {
  for (const close of closers.splice(0)) await close();
});

export async function blockRig(): Promise<BlockRig> {
  const mine = mkdtempSync(join(tmpdir(), 'agent-mine-'));
  const ours = mkdtempSync(join(tmpdir(), 'agent-ours-'));
  writeFileSync(join(ours, 'home.json'), '{ "sections": [] }\n');
  const user = nodeBlockFiles(mine);
  let now = Date.UTC(2026, 11, 1, 9, 30);
  const loader = await openBlockLoader({
    user,
    defaults: nodeBlockFiles(ours, { readOnly: true }),
    clock: { now: () => now++ },
  });
  closers.push(async () => {
    await loader.close();
    rmSync(mine, { recursive: true, force: true });
    rmSync(ours, { recursive: true, force: true });
  });
  return { deps: { loader, user }, has: path => existsSync(join(mine, path)) };
}
