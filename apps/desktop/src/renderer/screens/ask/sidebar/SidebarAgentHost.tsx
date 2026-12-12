/**
 * Mounts the sidebar agent on a controller: reads its state, keeps which step logs are open, and registers its keys.
 * The caller picks the agent (Claude Code, Codex or Aplos's) and passes the engine's block writer and the core;
 * until those land, `fakes.ts` stands in.
 */
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useRegisterCommands } from '../../../shell';
import { sidebarCommands } from './commands';
import type { SidebarAgent as Agent } from './controller';
import type { AgentKind } from './lines';
import { SidebarAgent, type SidebarHandlers } from './SidebarAgent';
import './sidebar.css';

export interface SidebarAgentHostProps {
  agent: Agent;
  tab: 'ask' | 'today';
  width: number;
  today: ReactNode;
  suggestions: readonly string[];
  onTabChange: (tab: 'ask' | 'today') => void;
  onClose: () => void;
  onWidthChange: (width: number) => void;
  onOpenSettings: () => void;
  /** Another agent picked in the sidebar; absent, the picker changes nothing. */
  onPowerChange?: (kind: AgentKind) => void;
  /** Aplos's agent has no key for its model. */
  keyMissing?: boolean;
}

function toggle(list: readonly string[], id: string): readonly string[] {
  return list.includes(id) ? list.filter(x => x !== id) : [...list, id];
}

export function SidebarAgentHost(props: SidebarAgentHostProps) {
  const { agent, onClose } = props;
  const state = useSyncExternalStore(agent.subscribe, agent.get);
  const [expanded, setExpanded] = useState<readonly string[]>([]);
  const commands = useMemo(() => sidebarCommands(agent, onClose), [agent, onClose]);
  useRegisterCommands(commands);
  const handlers: SidebarHandlers = {
    onTabChange: props.onTabChange,
    onClose,
    onWidthChange: props.onWidthChange,
    onOpenSettings: props.onOpenSettings,
    onFieldChange: agent.setField,
    onSubmit: () => void agent.ask(),
    onStop: agent.stop,
    onToggleSteps: id => setExpanded(list => toggle(list, id)),
    onUndo: id => void agent.undo(id),
    onRetryWrite: id => void agent.retryWrite(id),
    onDecide: agent.decide,
    onRetryGrant: id => void agent.retryGrant(id),
    onRetryTurn: question => void agent.ask(question),
    onPickSuggestion: question => void agent.ask(question),
    onPowerChange: props.onPowerChange ?? (() => undefined),
  };
  return (
    <div className="ask-screen" data-keyctx="ask">
      <SidebarAgent
        state={state}
        tab={props.tab}
        width={props.width}
        today={props.today}
        expandedSteps={expanded}
        suggestions={props.suggestions}
        handlers={handlers}
        keyMissing={props.keyMissing}
      />
    </div>
  );
}
