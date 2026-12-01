/**
 * The sidebar agent's state as pure functions: turns, the lines its writes left, and the grant cards it asked. The
 * controller drives it; the preview builds every state from it directly.
 */
import type { AgentPower, BlockWrite, GrantRequestCard } from './ports';

/** A write shows at once (`applied`); the engine may then refuse it, and Undo takes it back. */
export type WriteState = 'applied' | 'undone' | 'refused';

export interface WriteLine {
  id: string;
  write: BlockWrite;
  state: WriteState;
  undoId?: string;
  /** A plain reason after a refusal, or after an Undo the engine refused. */
  reason?: string;
  /** False when trying again cannot help (a panel without a coding agent). */
  retryable: boolean;
}

/** `pending` until you answer; `refused` when the core said no after your yes. */
export type GrantState = 'pending' | 'granted' | 'declined' | 'refused';

export interface GrantCard {
  id: string;
  request: GrantRequestCard;
  state: GrantState;
  reason?: string;
}

export type TurnState = 'working' | 'streaming' | 'answered' | 'stopped' | 'failed';

export interface SidebarTurn {
  id: string;
  question: string;
  state: TurnState;
  steps: readonly string[];
  answer: string;
  writes: readonly WriteLine[];
  grants: readonly GrantCard[];
}

export interface SidebarState {
  power: AgentPower | null;
  field: string;
  turns: readonly SidebarTurn[];
}

export function initialSidebar(power: AgentPower | null): SidebarState {
  return { power, field: '', turns: [] };
}

export function setField(state: SidebarState, field: string): SidebarState {
  return { ...state, field };
}

export function startTurn(state: SidebarState, id: string, question: string): SidebarState {
  const turn: SidebarTurn = {
    id,
    question,
    state: 'working',
    steps: [],
    answer: '',
    writes: [],
    grants: [],
  };
  return { ...state, field: '', turns: [...state.turns, turn] };
}

function mapTurn(
  state: SidebarState,
  turnId: string,
  fn: (turn: SidebarTurn) => SidebarTurn,
): SidebarState {
  return { ...state, turns: state.turns.map(turn => (turn.id === turnId ? fn(turn) : turn)) };
}

export function addStep(state: SidebarState, turnId: string, text: string): SidebarState {
  return mapTurn(state, turnId, turn => ({ ...turn, steps: [...turn.steps, text] }));
}

export function addText(state: SidebarState, turnId: string, text: string): SidebarState {
  return mapTurn(state, turnId, turn => ({
    ...turn,
    state: 'streaming',
    answer: turn.answer + text,
  }));
}

export function finishTurn(
  state: SidebarState,
  turnId: string,
  end: 'answered' | 'stopped' | 'failed',
): SidebarState {
  return mapTurn(state, turnId, turn => ({ ...turn, state: end }));
}

export function addWrite(state: SidebarState, turnId: string, line: WriteLine): SidebarState {
  return mapTurn(state, turnId, turn => ({ ...turn, writes: [...turn.writes, line] }));
}

export function setWrite(
  state: SidebarState,
  writeId: string,
  patch: Partial<Omit<WriteLine, 'id' | 'write'>>,
): SidebarState {
  return {
    ...state,
    turns: state.turns.map(turn => ({
      ...turn,
      writes: turn.writes.map(line => (line.id === writeId ? { ...line, ...patch } : line)),
    })),
  };
}

export function addGrant(state: SidebarState, turnId: string, card: GrantCard): SidebarState {
  return mapTurn(state, turnId, turn => ({ ...turn, grants: [...turn.grants, card] }));
}

export function setGrant(
  state: SidebarState,
  grantId: string,
  patch: Partial<Pick<GrantCard, 'state' | 'reason'>>,
): SidebarState {
  return {
    ...state,
    turns: state.turns.map(turn => ({
      ...turn,
      grants: turn.grants.map(card => (card.id === grantId ? { ...card, ...patch } : card)),
    })),
  };
}

export function findWrite(state: SidebarState, writeId: string): WriteLine | undefined {
  for (const turn of state.turns) {
    const line = turn.writes.find(w => w.id === writeId);
    if (line) return line;
  }
  return undefined;
}

export function findGrant(state: SidebarState, grantId: string): GrantCard | undefined {
  for (const turn of state.turns) {
    const card = turn.grants.find(g => g.id === grantId);
    if (card) return card;
  }
  return undefined;
}

/** The card waiting on you, if any (Return says yes, Esc says not now). */
export function pendingGrant(state: SidebarState): GrantCard | undefined {
  for (const turn of state.turns) {
    const card = turn.grants.find(g => g.state === 'pending');
    if (card) return card;
  }
  return undefined;
}

/** The newest write Undo would take back. */
export function newestUndoable(state: SidebarState): WriteLine | undefined {
  for (const turn of [...state.turns].reverse()) {
    const line = [...turn.writes].reverse().find(w => w.state === 'applied');
    if (line) return line;
  }
  return undefined;
}

export function isWorking(state: SidebarState): boolean {
  const last = state.turns.at(-1);
  return last?.state === 'working' || last?.state === 'streaming';
}
