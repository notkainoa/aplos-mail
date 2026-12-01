/**
 * Settings → Blocks as one of Settings' sections: the shell hands it the engine's block loader as `host.blocks`, and
 * Settings' toast and Undo stand in for the core's Undo line. Without a loader the section says it is not available.
 */
import { useMemo } from 'react';
import { NotAvailable } from '../parts';
import type { SectionProps } from '../sections/types';
import { BlocksSettings } from './BlocksSettings';
import type { BlocksHost } from './controller';
import { BLOCK_GROUPS } from './model';

export function BlocksSection({ host }: SectionProps) {
  const { blocks, toast, pushUndo } = host;
  const undoLine = useMemo<BlocksHost>(
    () => ({
      undoLine(message, undo) {
        toast?.(message);
        pushUndo?.({ label: message, undo });
      },
    }),
    [toast, pushUndo],
  );
  if (!blocks)
    return <NotAvailable section="blocks" anchor={BLOCK_GROUPS[0]!.anchor} label="Blocks" />;
  return <BlocksSettings source={blocks} host={undoLine} />;
}
