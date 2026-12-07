/**
 * Settings → Blocks wired to a source: reads it on mount, follows its file changes and hands the page its writes.
 * The engine's block loader is the source in the app; the preview and the tests pass the fake.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { BlocksPage, type BlocksPageActions, type ThemePick } from './BlocksPage';
import { createBlocksController, type BlocksHost } from './controller';
import type { BlocksSource } from './source';

export function BlocksSettings({
  source,
  host,
  theme,
}: {
  source: BlocksSource;
  host: BlocksHost;
  theme?: ThemePick;
}) {
  const [controller] = useState(() => createBlocksController(source, host));
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );

  useEffect(() => {
    void controller.load();
    return controller.dispose;
  }, [controller]);

  const actions = useMemo<BlocksPageActions>(
    () => ({
      reload: () => void controller.load(),
      reset: ref => void controller.reset(ref),
      openHistory: ref => void controller.openHistory(ref),
      closeHistory: controller.closeHistory,
      restore: (ref, version) => void controller.restore(ref, version),
      openCompare: ref => void controller.openCompare(ref),
      closeCompare: controller.closeCompare,
      keepMine: ref => void controller.keepMine(ref),
      useNew: ref => void controller.useNew(ref),
    }),
    [controller],
  );

  return <BlocksPage state={state} actions={actions} theme={theme} />;
}
