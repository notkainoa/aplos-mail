/**
 * Home in the running app (RETHINK Part 3 item 30): the bundled panel at `aplos-panel://home/` fills the pane in its
 * sandboxed frame, on Home's feed of the engine's records (`api.record.home`, re-read on each `Record` change). Return
 * opens the reader through the shell, Done, Later and Trash are `Thread/act` with one toast and its Undo, and the keys
 * Home doesn't bind (including Reply, Suggested Action and bulk Trash) come back to the shell's key layer with the
 * panel's focused conversation and selection context.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PanelGrant, PanelKeys } from '@aplos/contract/panels/protocol';
import { chordId, focusKindOf } from '../../commands/keys';
import type { Registry } from '../../commands/registry';
import { api, subscribeRecords, useAccounts, useSettings, type ThreadId } from '../../data';
import { isAiSortingActive, useAiSortingStatus } from '../../data/ai-sorting';
import {
  dismissToast,
  openCompose,
  pushToast,
  useRegisterCommands,
  useShellKeyLayer,
  useShellRegistry,
} from '../../shell';
import { openOverlays } from '../../shell/keys-dispatch';
import { regionOf } from '../../shell/regions';
import { grantFor } from '../../shell/panels/grant';
import type { InstalledPanel } from '../../shell/panels/installs';
import { PanelFrame } from '../../shell/panels/PanelFrame';
import { liveTheme } from '../../shell/panels/theme';
import type { PanelKeyContext, PanelWall } from '../../shell/panels/wall';
import { openExternal } from '../../mailframe/links';
import type { Confirmation } from '../lists/listActions';
import { ListConfirm } from '../lists/ListStates';
import { replayChord } from '../reader/ReaderPanelHost';
import { undoOperation } from '../undoOperation';
import { EmptyLine } from '../../ui/list';
import { HomeAiNotice } from './HomeAiNotice';
import type { OpenHow } from './homeActions';
import { densityOf } from './homeRows';
import { createHomeCore } from './live/homeCore';
import { createHomeFeed, type HomeFeed, type HomeFeedStats } from './live/homeFeed';
import { createHomePanelCommands } from './live/homePanelCommands';
import { followRecords, recordCallsFrom } from './live/recordCalls';

/** Home's keys win over the lists' (DESIGN §8), so they come first. */
const PANEL_CONTEXTS = ['home', 'list'] as const;

/** The keys file as the shell resolved it, for Home's contexts: the panel runs what it binds, the rest come back. */
export function homeKeysOf(registry: Pick<Registry, 'bindingsFor'>): PanelKeys {
  return {
    bindings: PANEL_CONTEXTS.flatMap(context =>
      registry
        .bindingsFor(context)
        .map(binding => ({ context, chord: chordId(binding.chord), command: binding.commandId })),
    ),
  };
}

/** Ours loads with what its manifest asks; a copy of yours in its place, with only what you gave it. */
export function homeGrantOf(panel: InstalledPanel): PanelGrant | null {
  return panel.source === 'default' ? (grantFor(panel.manifest) ?? null) : panel.grant;
}

export interface HomePanelHostProps {
  /** Home's panel as main lists it, when it may load. */
  readonly panel: InstalledPanel;
  readonly onOpen?: (id: ThreadId, how: OpenHow) => void;
  readonly onOneByOne?: () => void;
}

interface Latest {
  readonly registry: Pick<Registry, 'bindingsFor'>;
  readonly density: ReturnType<typeof densityOf>;
  readonly sectionLabels: Readonly<Record<string, string>>;
  readonly onOpen?: HomePanelHostProps['onOpen'];
  readonly onOneByOne?: HomePanelHostProps['onOneByOne'];
}

function useHomeCore(
  feed: HomeFeed,
  latest: { readonly current: Latest },
  root: { current: HTMLElement | null },
  forwarded: { current: PanelKeyContext | null },
  replaying: { current: boolean },
  labelListeners: { readonly current: Set<(labels: Readonly<Record<string, string>>) => void> },
) {
  return useMemo(
    () =>
      createHomeCore({
        feed,
        act: (conversationId, action) => api.thread.act({ ids: [conversationId], action }),
        push: toast => void pushToast(toast),
        dismiss: dismissToast,
        undo: opId => undoOperation(opId),
        open: id => latest.current.onOpen?.(id, 'open'),
        key: (chord, context) => {
          replaying.current = true;
          forwarded.current = context ?? null;
          try {
            replayChord(root.current, chord);
          } finally {
            forwarded.current = null;
            replaying.current = false;
          }
        },
        keys: () => homeKeysOf(latest.current.registry),
        theme: () => liveTheme(),
        density: () => latest.current.density,
        sectionLabels: () => latest.current.sectionLabels,
        onSectionLabels: listener => {
          labelListeners.current.add(listener);
          return () => {
            labelListeners.current.delete(listener);
          };
        },
      }),
    [feed, latest, root, forwarded, replaying, labelListeners],
  );
}

/** Whether Home may take keyboard focus when its panel greets: never steal it from a text field, overlay or dock. */
export function canFocusHomeFrame(
  root: HTMLElement | null,
  active: Element | null = typeof document === 'undefined' ? null : document.activeElement,
): boolean {
  if (!active) return true;
  if (
    typeof document !== 'undefined' &&
    (active === document.body || active === document.documentElement)
  )
    return true;
  if (root?.contains(active)) return true;
  if (focusKindOf(active) === 'text') return false;
  if (openOverlays(active).length > 0) return false;
  return !active.closest?.('[data-kind="dock"]');
}

const NO_SECTION_LABELS: Readonly<Record<string, string>> = {};
const INBOX_SECTION_LABELS: Readonly<Record<string, string>> = { needsYou: 'Inbox' };
/** If unsorted count does not decrease within this window while visible, report sorting as waiting to retry. */
const SORTING_WAIT_MS = 45_000;

export function HomePanelHost({ panel, onOpen, onOneByOne }: HomePanelHostProps) {
  const { registry } = useShellRegistry();
  const density = densityOf(useSettings()?.ui.density);
  const aiStatus = useAiSortingStatus();
  const aiActive = isAiSortingActive(aiStatus);
  const sectionLabels = aiActive ? NO_SECTION_LABELS : INBOX_SECTION_LABELS;
  const labelListeners = useRef(new Set<(labels: Readonly<Record<string, string>>) => void>());
  const latest = useRef<Latest>({ registry, density, sectionLabels, onOpen, onOneByOne });
  latest.current = { registry, density, sectionLabels, onOpen, onOneByOne };
  useEffect(() => {
    for (const listener of labelListeners.current) listener(sectionLabels);
  }, [sectionLabels]);
  const root = useRef<HTMLDivElement>(null);
  const forwarded = useRef<PanelKeyContext | null>(null);
  const replayingFromPanel = useRef(false);
  const wall = useRef<PanelWall | null>(null);
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  readyRef.current = ready;
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const confirmationRef = useRef<Confirmation | null>(confirmation);
  confirmationRef.current = confirmation;

  const accounts = useAccounts();
  const aiAllowedAccounts = useMemo(
    () =>
      accounts.length > 0 ? new Set(accounts.filter(a => a.aiAllowed).map(a => a.id)) : undefined,
    [accounts],
  );
  const feed = useMemo(() => createHomeFeed(recordCallsFrom(api.record)), []);
  const [showUnsorted, setShowUnsorted] = useState(false);
  const [sortingWaiting, setSortingWaiting] = useState(false);
  const [feedStats, setFeedStats] = useState<HomeFeedStats>(() => feed.stats());
  useEffect(() => {
    setFeedStats(feed.stats());
    return feed.onStats(setFeedStats);
  }, [feed]);
  const hideUnsorted = aiStatus.state === 'active' && !showUnsorted;
  useEffect(
    () => feed.setHideUnsorted(hideUnsorted, aiAllowedAccounts),
    [feed, hideUnsorted, aiAllowedAccounts],
  );
  useEffect(() => {
    if (feedStats.unsorted === 0 && showUnsorted) setShowUnsorted(false);
  }, [feedStats.unsorted, showUnsorted]);
  useEffect(() => {
    setSortingWaiting(false);
    if (aiStatus.state !== 'active' || feedStats.unsorted <= 0) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (typeof document !== 'undefined' && document.hidden) {
        timer = undefined;
        return;
      }
      timer = setTimeout(() => setSortingWaiting(true), SORTING_WAIT_MS);
    };
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
      } else {
        arm();
      }
    };
    arm();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [aiStatus.state, feedStats.unsorted]);
  const toggleUnsorted = useCallback(() => setShowUnsorted(value => !value), []);
  useEffect(() => followRecords(feed, subscribeRecords), [feed]);
  // Drop a stale bulk Trash confirmation if all of its fixed target IDs have already left Home.
  useEffect(
    () =>
      feed.onChange(() => {
        const pending = confirmationRef.current;
        if (pending && pending.ids.every(id => feed.known(id) === undefined)) {
          setConfirmation(null);
        }
      }),
    [feed],
  );

  const core = useHomeCore(feed, latest, root, forwarded, replayingFromPanel, labelListeners);
  const commands = useMemo(
    () =>
      createHomePanelCommands({
        context: () => forwarded.current,
        known: id => feed.known(id),
        act: (ids, action) => api.thread.act({ ids: [...ids], action }),
        push: toast => void pushToast(toast),
        dismiss: dismissToast,
        undo: opId => undoOperation(opId),
        open: (id, how) => latest.current.onOpen?.(id, how),
        openLink: url => {
          if (url.startsWith('https://')) openExternal(url);
        },
        forward: id => openCompose({ forward: { threadId: id } }),
        oneByOne: () => latest.current.onOneByOne?.(),
        confirmation: () => confirmationRef.current,
        setConfirmation,
        clearSelection: () => wall.current?.command('clearSelection'),
        panelCommand: command => wall.current?.command(command),
        panelReady: () => {
          if (!readyRef.current || sortingEmptyRef.current || replayingFromPanel.current)
            return false;
          const active = typeof document === 'undefined' ? null : document.activeElement;
          const region = regionOf(active);
          return region !== 'sidebar' && region !== 'dock';
        },
      }),
    [feed],
  );
  useRegisterCommands(commands.handlers);
  useShellKeyLayer({ contexts: confirmation ? ['dialog'] : ['home', 'list'] });

  const focusFrame = useCallback(() => {
    const frame = root.current?.querySelector('iframe');
    frame?.focus();
    frame?.contentWindow?.focus();
  }, []);
  const handleConfirmTrash = useCallback(() => {
    commands.confirmTrash();
    focusFrame();
  }, [commands, focusFrame]);
  const handleCancelTrash = useCallback(() => {
    commands.cancelTrash();
    focusFrame();
  }, [commands, focusFrame]);

  const key = JSON.stringify([panel.manifest, panel.grant]);
  // Same manifest and grant, same frame: a fresh list from main must not reconnect Home.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => panel, [key]);
  const grant = useMemo(() => homeGrantOf(shown), [shown]);
  const onWall = useCallback((next: PanelWall | null) => {
    wall.current = next;
    if (!next) setReady(false);
  }, []);
  const sortingEmpty = hideUnsorted && feedStats.unsorted > 0 && feedStats.visible === 0;
  const sortingEmptyRef = useRef(sortingEmpty);
  sortingEmptyRef.current = sortingEmpty;
  const prevSortingEmpty = useRef(sortingEmpty);
  useEffect(() => {
    const wasEmpty = prevSortingEmpty.current;
    prevSortingEmpty.current = sortingEmpty;
    if (ready && wasEmpty && !sortingEmpty && canFocusHomeFrame(root.current)) focusFrame();
  }, [ready, sortingEmpty, focusFrame]);

  // Keys go to Home once the panel has greeted, unless focus has already moved to a text field, overlay or dock.
  const onGreeted = useCallback(() => {
    setReady(true);
    if (!sortingEmptyRef.current && canFocusHomeFrame(root.current)) focusFrame();
  }, [focusFrame]);

  if (!grant) return null;
  return (
    <div
      className="aplos-home-panel"
      data-screen="home"
      data-keyctx="home"
      data-ready={ready ? 'true' : 'false'}
      data-sorting-empty={sortingEmpty ? 'true' : undefined}
      ref={root}
    >
      {!sortingEmpty ? (
        <HomeAiNotice
          status={aiStatus}
          unsortedCount={aiStatus.state === 'active' ? feedStats.unsorted : 0}
          hidingUnsorted={hideUnsorted}
          sortingWaiting={sortingWaiting}
          onToggleUnsorted={toggleUnsorted}
        />
      ) : null}
      <div
        className="aplos-home-panel__frame"
        aria-hidden={sortingEmpty || undefined}
        inert={sortingEmpty || undefined}
      >
        <PanelFrame
          key={key}
          manifest={shown.manifest}
          grant={grant}
          core={core}
          onWall={onWall}
          onGreeted={onGreeted}
        />
      </div>
      {sortingEmpty ? (
        <div className="aplos-home-sorting-empty" role="status">
          <EmptyLine
            placement="pane"
            text={
              sortingWaiting
                ? `Sorting paused (${feedStats.unsorted} waiting)`
                : `Sorting ${feedStats.unsorted} ${feedStats.unsorted === 1 ? 'email' : 'emails'}`
            }
            detail={
              sortingWaiting
                ? 'Waiting for the AI provider to retry. You can show unsorted mail meanwhile.'
                : 'Unsorted mail is hidden while sorting finishes.'
            }
            action={{ label: 'Show unsorted', emphasis: 'text', onSelect: toggleUnsorted }}
          />
        </div>
      ) : null}
      {confirmation ? (
        <ListConfirm
          confirmation={confirmation}
          onConfirm={handleConfirmTrash}
          onCancel={handleCancelTrash}
        />
      ) : null}
    </div>
  );
}
