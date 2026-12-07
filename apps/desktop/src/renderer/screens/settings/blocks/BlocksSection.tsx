/**
 * Settings → Blocks as one of Settings' sections: the shell hands it the engine's block loader as `host.blocks`, and
 * Settings' toast and Undo stand in for the core's Undo line. Without a loader the section says it is not available.
 */
import { useMemo } from 'react';
import { NotAvailable } from '../parts';
import type { SectionProps } from '../sections/types';
import type { ThemePick } from './BlocksPage';
import { BlocksSettings } from './BlocksSettings';
import type { BlocksHost } from './controller';
import { BLOCK_GROUPS, themeChoice } from './model';
import { PanelsGroup } from './PanelsGroup';

export function BlocksSection({ host, data, actions }: SectionProps) {
  const { blocks, panels, toast, pushUndo } = host;
  const chosen = data.settings.appearance?.theme ?? null;
  const theme = useMemo<ThemePick>(
    () => ({
      chosen,
      use: name => void actions.set({ appearance: { theme: themeChoice(name) } }, 'use that theme'),
    }),
    [chosen, actions],
  );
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
      <BlocksSettings source={blocks} host={undoLine} theme={theme} />
      {panelsGroup}
    </>
  );
}
