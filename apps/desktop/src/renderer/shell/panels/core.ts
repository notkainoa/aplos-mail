/**
 * The core behind an installed panel's wall in the running app. The engine's panel reads are not wired to the page
 * yet, so for now a panel reads no records and every change it proposes is refused with a plain reason (its row comes
 * back with Retry); opening a conversation, handing a key back, the theme and changes from the core already work.
 */
import { useMemo } from 'react';
import { openThread } from '../index';
import { replayCoreChord, chordOfEvent } from './keys';
import { liveTheme } from './theme';
import type { PanelCore } from './wall';

export const NOT_YET = "Panels can't change mail yet. Nothing changed.";

export function createAppPanelCore(open: (conversationId: string) => void): PanelCore {
  return {
    readSection: async () => ({ records: [] }),
    record: async () => undefined,
    text: async () => [],
    apply: async () => ({ ok: false, reason: NOT_YET }),
    open,
    key: chord => {
      const core = chordOfEvent({ key: chord });
      if (core) replayCoreChord(core);
    },
    keys: () => ({ bindings: [] }),
    theme: () => liveTheme(),
    density: () => 'comfortable',
    onChange: () => () => undefined,
  };
}

export function usePanelCore(): PanelCore {
  return useMemo(() => createAppPanelCore(id => openThread(id)), []);
}
