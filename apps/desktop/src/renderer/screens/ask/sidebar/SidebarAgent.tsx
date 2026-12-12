/**
 * The sidebar agent's screen (RETHINK Part 4 items 1 to 3, DESIGN §7.7): the Ask dock with turns that answer and
 * customise. Each block the agent wrote is one plain line with Undo ("New section Soccer. Undo"); a refused write
 * says why with Retry. Sending, forwarding and deleting forever are a confirmation card that waits for you.
 * Presentational: state comes from `sidebar.model`, every change goes out through `handlers`.
 */
import type { KeyboardEvent, ReactNode } from 'react';
import { AskDock, AskTurn } from '../../../ui/ask';
import { Btn } from '../../../ui/compose/parts';
import type { AnswerParagraph, ProposalCardProps, StepLogProps } from '../../../ui/props';
import {
  actionCopy,
  AGENT_CHOICES,
  nextAgent,
  actionRefusedLine,
  panelCopy,
  writeCopy,
  powerLine,
  powerName,
  refusedLine,
  undoneLine,
  writtenLine,
  type AgentKind,
  type CardCopy,
} from './lines';
import type { AgentPower } from './ports';
import {
  isWorking,
  newestUndoable,
  type GrantCard,
  type SidebarState,
  type SidebarTurn,
  type WriteLine,
} from './sidebar.model';

export interface SidebarHandlers {
  onTabChange: (tab: 'ask' | 'today') => void;
  onClose: () => void;
  onWidthChange: (width: number) => void;
  onOpenSettings: () => void;
  onFieldChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onToggleSteps: (turnId: string) => void;
  onUndo: (writeId: string) => void;
  onRetryWrite: (writeId: string) => void;
  onDecide: (grantId: string, yes: boolean) => void;
  onRetryGrant: (grantId: string) => void;
  onRetryTurn: (question: string) => void;
  onPickSuggestion: (question: string) => void;
  /** Another agent picked: Aplos's, your Claude Code or your Codex. */
  onPowerChange: (kind: AgentKind) => void;
}

export interface SidebarAgentProps {
  state: SidebarState;
  tab: 'ask' | 'today';
  width: number;
  today: ReactNode;
  expandedSteps: readonly string[];
  suggestions: readonly string[];
  handlers: SidebarHandlers;
  /** Aplos's agent has no key for its model (`Ai/status`), so the power line says what to do. */
  keyMissing?: boolean;
}

/** The answer as paragraphs; a blank line starts a new one. */
export function paragraphs(answer: string): AnswerParagraph[] {
  return answer
    .split(/\n{2,}/)
    .map(text => text.trim())
    .filter(Boolean)
    .map(text => [{ kind: 'text', text }]);
}

function stepLog(
  turn: SidebarTurn,
  expanded: boolean,
  onToggle: () => void,
): StepLogProps | undefined {
  if (turn.steps.length === 0) return undefined;
  const last = turn.steps[turn.steps.length - 1];
  if (turn.state === 'working')
    return { current: last, summary: '', steps: turn.steps, expanded: false, onToggle };
  const summary = turn.steps.length > 1 ? `${last} · ${turn.steps.length} steps` : last;
  return { summary, steps: turn.steps, expanded, onToggle };
}

export function cardCopy(card: GrantCard): CardCopy {
  const { request } = card;
  if (request.kind === 'action') return actionCopy(request);
  if (request.kind === 'write') return writeCopy(request.write, request.preview);
  return panelCopy(request.manifest.title, request.asked);
}

function proposal(card: GrantCard, onDecide: SidebarHandlers['onDecide']): ProposalCardProps {
  const copy = cardCopy(card);
  return {
    kicker: copy.kicker,
    title: copy.title,
    consequence: copy.consequence,
    confirmLabel: copy.confirmLabel,
    state: card.state === 'pending' ? 'pending' : 'applied',
    appliedText: copy.appliedText,
    onConfirm: () => onDecide(card.id, true),
    onDismiss: () => onDecide(card.id, false),
  };
}

/** The text of a write's line. */
export function writeText(line: WriteLine): string {
  if (line.state === 'undone') return undoneLine(line.write);
  if (line.state === 'refused') return refusedLine(line.write, line.reason ?? '');
  const base = writtenLine(line.write);
  return line.reason ? `${base} ${line.reason}` : base;
}

function WriteRow(props: { line: WriteLine; newest: boolean; handlers: SidebarHandlers }) {
  const { line, newest, handlers } = props;
  return (
    <p className="sidebar-agent__line" data-state={line.state}>
      <span>{writeText(line)}</span>
      {line.state === 'applied' ? (
        <Btn
          variant="text"
          label="Undo"
          commandId={newest ? 'app.undo' : undefined}
          onPress={() => handlers.onUndo(line.id)}
        />
      ) : null}
      {line.state === 'refused' && line.retryable ? (
        <Btn variant="text" label="Retry" onPress={() => handlers.onRetryWrite(line.id)} />
      ) : null}
    </p>
  );
}

/** A card you answered no to, or one the core refused after your yes. */
function GrantRow(props: { card: GrantCard; handlers: SidebarHandlers }) {
  const { card, handlers } = props;
  if (card.state === 'declined') {
    return (
      <p className="sidebar-agent__line" data-state="declined">
        <span>{cardCopy(card).declinedText}</span>
      </p>
    );
  }
  if (card.state !== 'refused' || card.request.kind !== 'action') return null;
  return (
    <p className="sidebar-agent__line" data-state="refused">
      <span>{actionRefusedLine(card.request, card.reason ?? '')}</span>
      <Btn variant="text" label="Retry" onPress={() => handlers.onRetryGrant(card.id)} />
    </p>
  );
}

function Turn(props: {
  turn: SidebarTurn;
  power: AgentPower;
  expanded: boolean;
  newestId: string | undefined;
  handlers: SidebarHandlers;
}) {
  const { turn, power, expanded, newestId, handlers } = props;
  const shown = turn.grants.filter(g => g.state === 'pending' || g.state === 'granted').at(-1);
  return (
    <section className="sidebar-agent__turn" aria-label={turn.question}>
      <AskTurn
        id={turn.id}
        question={turn.question}
        state={turn.state}
        steps={stepLog(turn, expanded, () => handlers.onToggleSteps(turn.id))}
        answer={paragraphs(turn.answer)}
        citations={[]}
        provider={powerName(power)}
        proposal={shown ? proposal(shown, handlers.onDecide) : undefined}
        onOpenCitation={() => undefined}
        onRetry={() => handlers.onRetryTurn(turn.question)}
        onUseAnotherProvider={handlers.onOpenSettings}
        onOpenSettings={handlers.onOpenSettings}
      />
      {turn.writes.map(line => (
        <WriteRow key={line.id} line={line} newest={line.id === newestId} handlers={handlers} />
      ))}
      {turn.grants.map(card => (
        <GrantRow key={card.id} card={card} handlers={handlers} />
      ))}
    </section>
  );
}

/** Which agent answers: a radio group, ← and → move along it. */
export function PowerPicker({
  power,
  onPowerChange,
}: {
  power: AgentPower;
  onPowerChange: (kind: AgentKind) => void;
}) {
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    onPowerChange(nextAgent(power.kind, event.key === 'ArrowRight' ? 1 : -1));
  }
  return (
    <div className="sidebar-agent__agents" role="radiogroup" aria-label="Agent" onKeyDown={onKey}>
      {AGENT_CHOICES.map(choice => (
        <button
          key={choice.kind}
          type="button"
          role="radio"
          className="sidebar-agent__agent"
          title={choice.hint}
          aria-checked={power.kind === choice.kind}
          tabIndex={power.kind === choice.kind ? 0 : -1}
          onClick={() => onPowerChange(choice.kind)}
        >
          {choice.label}
        </button>
      ))}
    </div>
  );
}

function Conversation(props: SidebarAgentProps & { power: AgentPower }) {
  const { state, power, expandedSteps, handlers, keyMissing } = props;
  const newestId = newestUndoable(state)?.id;
  return (
    <div className="sidebar-agent">
      <PowerPicker power={power} onPowerChange={handlers.onPowerChange} />
      <p className="sidebar-agent__power">{powerLine(power, keyMissing)}</p>
      {state.turns.map(turn => (
        <Turn
          key={turn.id}
          turn={turn}
          power={power}
          expanded={expandedSteps.includes(turn.id)}
          newestId={newestId}
          handlers={handlers}
        />
      ))}
    </div>
  );
}

export function SidebarAgent(props: SidebarAgentProps) {
  const { state, tab, width, today, suggestions, handlers } = props;
  const power = state.power;
  const hasTurns = state.turns.length > 0;
  return (
    <AskDock
      tab={tab}
      onTabChange={handlers.onTabChange}
      onClose={handlers.onClose}
      width={width}
      onWidthChange={handlers.onWidthChange}
      providerReady={power !== null}
      onOpenSettings={handlers.onOpenSettings}
      conversation={power && hasTurns ? <Conversation {...props} power={power} /> : undefined}
      empty={
        hasTurns
          ? undefined
          : {
              suggestions,
              recents: [],
              onPickSuggestion: handlers.onPickSuggestion,
              onOpenRecent: () => undefined,
            }
      }
      today={today}
      value={state.field}
      onChange={handlers.onFieldChange}
      onSubmit={() => handlers.onSubmit()}
      working={isWorking(state)}
      onStop={handlers.onStop}
      queued={[]}
      onQueuedChange={() => undefined}
      onSendQueuedNow={() => undefined}
    />
  );
}
