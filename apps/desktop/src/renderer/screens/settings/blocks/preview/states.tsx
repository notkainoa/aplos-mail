/**
 * The blocks preview's states, each the fake source plus what was done to it. The core draws the Undo line in the app;
 * here a ToastStack stands in for it until the panel host lands on next.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ToastStack } from '../../../../ui/surfaces';
import type { ToastData } from '../../../../ui/props';
import { BlocksPage, type BlocksPageActions, type ThemePick } from '../BlocksPage';
import { createBlocksController, type BlocksController } from '../controller';
import { createFakeBlocksSource, type FakeBlocksSource } from '../fake';
import { themeChoice } from '../model';
import type { BlocksSnapshot } from '../source';
import { COMPARISONS, DEFAULTS, HISTORY, NOW, SNAPSHOT, WITH_BROKEN } from './fixtures';

export interface BlocksStateSpec {
  readonly title: string;
  readonly snapshot: BlocksSnapshot;
  readonly run?: (controller: BlocksController, source: FakeBlocksSource) => Promise<void>;
  /** `appearance.theme` when the state opens; null (the default) is Paper. */
  readonly chosenTheme?: string | null;
}

const PEOPLE = { kind: 'section', name: 'people' } as const;
const STANDARD = { kind: 'keys', name: 'standard' } as const;

export const STATES: Readonly<Record<string, BlocksStateSpec>> = {
  'in-use': {
    title: 'Every kind, ours and yours; an edited default with Reset',
    snapshot: SNAPSHOT,
  },
  'reset-done': {
    title: 'Reset confirmed, with the Undo line',
    snapshot: SNAPSHOT,
    run: controller => controller.reset(PEOPLE),
  },
  skipped: { title: 'Skipped files with their plain reason', snapshot: WITH_BROKEN },
  'theme-picked': {
    title: 'Your own theme picked: Harbor in use, Paper offers Use this theme',
    snapshot: SNAPSHOT,
    chosenTheme: 'harbor',
  },
  'theme-broken': {
    title: 'A picked theme that fails the contrast check: Paper in use, the reason shown',
    snapshot: WITH_BROKEN,
    chosenTheme: 'neon',
  },
  history: {
    title: 'One file’s history, newest first',
    snapshot: SNAPSHOT,
    run: controller => controller.openHistory({ kind: 'rule', name: 'shop-archive' }),
  },
  refused: {
    title: 'A refused Reset, put back with its reason and Try again',
    snapshot: SNAPSHOT,
    run: async (controller, source) => {
      source.refuseNext(
        'The data folder is read-only, so People is unchanged. Check its permissions, then try again.',
      );
      await controller.reset(PEOPLE);
    },
  },
  compare: {
    title:
      'An edited default beside the original Aplos updated, with Keep mine and Use the new one',
    snapshot: SNAPSHOT,
    run: controller => controller.openCompare(STANDARD),
  },
  'used-new': {
    title: 'Use the new one confirmed, with the Undo line',
    snapshot: SNAPSHOT,
    run: controller => controller.useNew(STANDARD),
  },
  'read-failed': {
    title: 'The blocks could not be read',
    snapshot: SNAPSHOT,
    run: async (controller, source) => {
      source.failNextRead();
      await controller.load();
    },
  },
};

export function PreviewBlocks({ spec }: { spec: BlocksStateSpec }) {
  const [toasts, setToasts] = useState<readonly ToastData[]>([]);
  const [undos] = useState(() => new Map<string, () => void>());
  const [chosen, setChosen] = useState(spec.chosenTheme ?? null);
  const theme = useMemo<ThemePick>(
    () => ({ chosen, use: name => setChosen(themeChoice(name)) }),
    [chosen],
  );
  const [{ controller, source }] = useState(() => {
    const fake = createFakeBlocksSource({
      snapshot: spec.snapshot,
      history: HISTORY,
      defaults: DEFAULTS,
      comparisons: COMPARISONS,
      now: NOW,
    });
    const made = createBlocksController(fake, {
      undoLine: (message, undo) => {
        const id = `undo-${undos.size}`;
        undos.set(id, undo);
        setToasts(list => [
          ...list,
          {
            id,
            kind: 'undone',
            message,
            undoable: true,
            persistent: true,
            actions: [{ id: 'undo', label: 'Undo' }],
          },
        ]);
      },
    });
    return { controller: made, source: fake };
  });
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  // Strict mode runs the effect twice; the state's script runs once.
  const ran = useRef(false);

  useEffect(() => {
    void controller.load().then(() => {
      if (ran.current) return;
      ran.current = true;
      return spec.run?.(controller, source);
    });
    return controller.dispose;
  }, [controller, source, spec]);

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

  return (
    <>
      <BlocksPage state={state} actions={actions} theme={theme} />
      <ToastStack
        toasts={toasts}
        onAction={id => {
          undos.get(id)?.();
          setToasts(list => list.filter(t => t.id !== id));
        }}
        onDismiss={id => setToasts(list => list.filter(t => t.id !== id))}
      />
    </>
  );
}
