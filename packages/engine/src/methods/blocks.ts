import type { BlocksService } from '../blocks/live/service';
import { contractError } from '../runtime/errors';
import type { AreaHandlers, MethodContext } from './types';

/** The `blocks` area (Settings → Blocks), served by lane `eng-blocks`' running loader (`blocks/module.ts`). */

async function running(ctx: MethodContext): Promise<BlocksService> {
  const service = await ctx.services.blocks?.open();
  if (!service)
    throw contractError({ type: 'unavailable', message: 'Settings blocks are not running yet.' });
  return service;
}

export const handlers: AreaHandlers<'blocks'> = {
  'Blocks/read': async (_args, ctx) => (await running(ctx)).read(),
  'Blocks/history': async ({ ref }, ctx) => ({ versions: await (await running(ctx)).history(ref) }),
  'Blocks/compare': async ({ ref }, ctx) => {
    const comparison = await (await running(ctx)).compare(ref);
    if (!comparison)
      throw contractError({ type: 'notFound', message: 'There is no copy of yours to compare.' });
    return comparison;
  },
  'Blocks/keepMine': async ({ ref }, ctx) => (await running(ctx)).keepMine(ref),
  'Blocks/reset': async ({ ref }, ctx) => (await running(ctx)).reset(ref),
  'Blocks/save': async ({ ref, text }, ctx) => (await running(ctx)).save(ref, text),
  'Blocks/restore': async ({ ref, versionId }, ctx) => (await running(ctx)).restore(ref, versionId),
  'Blocks/preview': async ({ ref, text }, ctx) => (await running(ctx)).preview(ref, text),
};
