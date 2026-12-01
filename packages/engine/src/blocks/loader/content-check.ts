/**
 * The full check a block file gets when it loads: its schema (`checkBlock`), then what a schema cannot say. A theme
 * must keep Paper's contrast minimums and a keys file may only name registry commands, once per key, without
 * rebinding Esc or ⌘K (RETHINK.md Part 3 item 19). A file that fails is skipped whole, with the plain reasons.
 */
import type { CommandRegistry } from '../check/commands';
import { checkKeys } from '../check/keys';
import { checkThemeContrast } from '../check/contrast';
import type { BlockBodies, BlockFileKind } from '../types';
import { checkBlock, type BlockCheck } from './schema-check';

function contentReasons(
  kind: BlockFileKind,
  block: BlockBodies[BlockFileKind],
  commands: CommandRegistry | undefined,
): readonly string[] {
  if (kind === 'theme') return checkThemeContrast(block as BlockBodies['theme']).reasons;
  // A keys file of yours lays its bindings over the default keymap, so it need not bind Esc and ⌘K itself.
  if (kind === 'keys')
    return checkKeys(block as BlockBodies['keys'], { requireProtected: false, commands }).reasons;
  return [];
}

/** The first reason, and how many more, as `checkBlock` words it. */
function summary(reasons: readonly string[]): string {
  const more = reasons.length - 1;
  if (more === 0) return reasons[0];
  return `${reasons[0].replace(/\.$/, '')} (and ${more} more problem${more === 1 ? '' : 's'}).`;
}

/** `commands` is every command a keys file may name; absent, the core registry (panels add their own). */
export function checkBlockContent<K extends BlockFileKind>(
  kind: K,
  json: string,
  commands?: CommandRegistry,
): BlockCheck<K> {
  const check = checkBlock(kind, json);
  if (!check.ok) return check;
  const reasons = contentReasons(kind, check.block, commands);
  return reasons.length === 0 ? check : { ok: false, reason: summary(reasons) };
}
