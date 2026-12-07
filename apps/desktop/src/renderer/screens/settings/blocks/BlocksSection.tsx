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
import { PanelsGroup } from './PanelsGroup';

export function BlocksSection({ host }: SectionProps) {
  const { blocks, panels, toast, pushUndo } = host;
  const undoLine = useMemo<BlocksHost>(
    () => ({
      undoLine(message, undo) {
        toast?.(message);
        pushUndo?.({ label: message, undo });
      },
    }),
    [toast, pushUndo],
  );
  const panelsGroup = panels ? <PanelsGroup panels={panels} host={undoLine} /> : null;
  if (!blocks)
    return (
      <>
        <NotAvailable section="blocks" anchor={BLOCK_GROUPS[0]!.anchor} label="Blocks" />
        {panelsGroup}
      </>
    );
  return (
    <>
      <BlocksSettings source={blocks} host={undoLine} />
      {panelsGroup}
    </>
  );
}
