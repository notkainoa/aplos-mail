/**
 * Home in the running app (RETHINK Part 3 item 30): the bundled panel at `aplos-panel://home/` fills the pane in its
 * sandboxed frame, on Home's feed of the engine's records (`api.record.home`, re-read on each `Record` change). Return
 * opens the reader through the shell, Done, Later and Trash are `Thread/act` with one toast and its Undo, and the keys
 * Home doesn't bind come back to the shell's key layer from here.
 */
import { useEffect, useMemo, useRef } from 'react';
import type { PanelGrant, PanelKeys } from '@aplos/contract/panels/protocol';
import { chordId } from '../../commands/keys';
import type { Registry } from '../../commands/registry';
import { api, subscribeRecords, useSettings, type ThreadId } from '../../data';
import { dismissToast, pushToast, useShellRegistry } from '../../shell';
import { grantFor } from '../../shell/panels/grant';
import type { InstalledPanel } from '../../shell/panels/installs';
import { PanelFrame } from '../../shell/panels/PanelFrame';
import { liveTheme } from '../../shell/panels/theme';
import { replayChord } from '../reader/ReaderPanelHost';
import { undoOperation } from '../undoOperation';
import type { OpenHow } from './homeActions';
import { densityOf } from './homeRows';
import { createHomeCore } from './live/homeCore';
import { createHomeFeed } from './live/homeFeed';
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
}

interface Latest {
  readonly registry: Pick<Registry, 'bindingsFor'>;
  readonly density: ReturnType<typeof densityOf>;
  readonly onOpen?: HomePanelHostProps['onOpen'];
}

function useHomeCore(latest: { readonly current: Latest }, root: { current: HTMLElement | null }) {
  const feed = useMemo(() => createHomeFeed(recordCallsFrom(api.record)), []);
  useEffect(() => followRecords(feed, subscribeRecords), [feed]);
  return useMemo(
    () =>
      createHomeCore({
        feed,
        act: (conversationId, action) => api.thread.act({ ids: [conversationId], action }),
        push: toast => void pushToast(toast),
        dismiss: dismissToast,
        undo: opId => undoOperation(opId),
        open: id => latest.current.onOpen?.(id, 'open'),
        key: chord => replayChord(root.current, chord),
        keys: () => homeKeysOf(latest.current.registry),
        theme: () => liveTheme(),
        density: () => latest.current.density,
      }),
    [feed, latest, root],
  );
}

export function HomePanelHost({ panel, onOpen }: HomePanelHostProps) {
  const { registry } = useShellRegistry();
  const density = densityOf(useSettings()?.ui.density);
  const latest = useRef<Latest>({ registry, density, onOpen });
  latest.current = { registry, density, onOpen };
  const root = useRef<HTMLDivElement>(null);
  const core = useHomeCore(latest, root);
  const key = JSON.stringify([panel.manifest, panel.grant]);
  // Same manifest and grant, same frame: a fresh list from main must not reconnect Home.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => panel, [key]);
  const grant = useMemo(() => homeGrantOf(shown), [shown]);
  // Keys go to Home as soon as it shows, as they went to the list it replaces.
  useEffect(() => root.current?.querySelector('iframe')?.focus(), [key]);
  if (!grant) return null;
  return (
    <div className="aplos-home-panel" data-screen="home" data-keyctx="home" ref={root}>
      <PanelFrame key={key} manifest={shown.manifest} grant={grant} core={core} />
    </div>
  );
}
