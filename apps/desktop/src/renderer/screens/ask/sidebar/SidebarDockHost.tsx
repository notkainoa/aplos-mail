/**
 * The sidebar agent in the shell's dock slot (S7c): the controller on the engine bridge (`bridge.ts`), Aplos's agent
 * on the model Settings → AI picks for Ask, Today on its tab and the dock width shared with `askStore`.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { api, useSettings } from '../../../data';
import { navigate, useAppRoute } from '../../../shell';
import { FALLBACK_SUGGESTIONS } from '../ask.model';
import { askStore, useDock } from '../askStore';
import { TodayHost } from '../../today/TodayHost';
import { bridgeRunner, bridgeWriter, refusingCore, type AgentClient } from './bridge';
import { createSidebarAgent } from './controller';
import type { AgentKind } from './lines';
import { powerOf } from './power';
import { isWorking } from './sidebar.model';
import { SidebarAgentHost } from './SidebarAgentHost';

export interface SidebarDockHostProps {
  client: AgentClient;
  tab: 'ask' | 'today';
  onTab: (tab: 'ask' | 'today') => void;
  onClose: () => void;
}

/**
 * Whether Ask's model has what it needs (`Ai/status`), asked again when settings change, when you come back from
 * another screen or window (as after adding a key in Settings → AI) and after each answer. Undefined until it answers.
 */
function useAskReady(settings: unknown, screen: unknown, working: boolean): boolean | undefined {
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    let live = true;
    const load = () =>
      void api.ai
        .status()
        .then(status => {
          if (live) setReady(status.features.some(f => f.feature === 'ask' && f.ready));
        })
        .catch(() => undefined);
    load();
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [settings, screen, working]);
  return ready;
}

export function SidebarDockHost({ client, tab, onTab, onClose }: SidebarDockHostProps) {
  const settings = useSettings();
  const dock = useDock();
  const power = powerOf(settings);
  const key = power ? JSON.stringify(power) : '';
  const agent = useMemo(
    () =>
      createSidebarAgent({
        runner: bridgeRunner(client),
        writer: bridgeWriter(client),
        core: refusingCore(),
        power,
      }),
    // Another agent, or a new Ask model in Settings → AI, starts a fresh conversation on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, key],
  );
  const state = useSyncExternalStore(agent.subscribe, agent.get);
  const askReady = useAskReady(settings, useAppRoute(), isWorking(state));
  // A replaced or closed conversation stops its run, so nothing it writes lands out of sight.
  useEffect(() => () => agent.stop(), [agent]);
  // The palette's Ask row: its question waits until an agent is ready and the last answer has finished.
  useEffect(() => {
    const question = dock.pendingQuestion;
    if (!question || !state.power || isWorking(state)) return;
    askStore.update(s => ({ ...s, pendingQuestion: undefined }));
    // Asking clears the field; a draft typed while the palette's question waited stays.
    const draft = state.field;
    void agent.ask(question);
    if (draft) agent.setField(draft);
  }, [agent, state, dock.pendingQuestion]);
  return (
    <SidebarAgentHost
      agent={agent}
      tab={tab}
      width={dock.width}
      today={<TodayHost />}
      suggestions={FALLBACK_SUGGESTIONS}
      onTabChange={onTab}
      onClose={onClose}
      onWidthChange={width => askStore.update(s => ({ ...s, width }))}
      onOpenSettings={() => navigate('settings')}
      keyMissing={power?.kind === 'aplos' && askReady === false}
      onPowerChange={(kind: AgentKind) =>
        void api.settings.set({ patch: { ai: { agent: kind } } }).catch(() => undefined)
      }
    />
  );
}
