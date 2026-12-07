/**
 * The sidebar agent's controller: runs one question at a time through the chosen agent, gives it the two tools it
 * has, and keeps the state the screen draws. A block write shows its line at once and the engine confirms or refuses
 * it after; Undo works the same way. An irreversible request only ever becomes a card: the core is called after
 * your yes and never otherwise, and stopping the turn answers every open card with no.
 */
import { PANEL_NEEDS_CODING_AGENT } from './lines';
import type {
  AgentEvent,
  AgentPower,
  AgentRunner,
  AgentTools,
  BlockWrite,
  BlockWriter,
  GrantRequestCard,
  IrreversibleCore,
  IrreversibleRequest,
  RequestOutcome,
  WriteResult,
} from './ports';
import {
  addGrant,
  addStep,
  addText,
  addWrite,
  findGrant,
  findWrite,
  finishTurn,
  initialSidebar,
  isWorking,
  newestUndoable,
  setField,
  setGrant,
  setWrite,
  startTurn,
  type SidebarState,
} from './sidebar.model';

export interface SidebarDeps {
  runner: AgentRunner;
  writer: BlockWriter;
  core: IrreversibleCore;
  power: AgentPower | null;
}

export interface SidebarAgent {
  get: () => SidebarState;
  subscribe: (listener: () => void) => () => void;
  setField: (value: string) => void;
  /** Asks the field's question (or `question`); a no-op while a turn runs or with no agent set up. */
  ask: (question?: string) => Promise<void>;
  stop: () => void;
  undo: (writeId: string) => Promise<void>;
  retryWrite: (writeId: string) => Promise<void>;
  decide: (grantId: string, yes: boolean) => void;
  retryGrant: (grantId: string) => Promise<void>;
  undoNewest: () => Promise<void>;
}

function counter(prefix: string): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `${prefix}-${n}`;
  };
}

export function createSidebarAgent(deps: SidebarDeps): SidebarAgent {
  let state = initialSidebar(deps.power);
  const listeners = new Set<() => void>();
  const turnId = counter('turn');
  const writeId = counter('write');
  const grantId = counter('grant');
  const writes = new Map<string, Promise<WriteResult>>();
  const answers = new Map<string, (yes: boolean) => void>();
  const actions = new Map<string, IrreversibleRequest>();
  let running: AbortController | undefined;

  function set(next: SidebarState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function askGrant(turn: string, request: GrantRequestCard, signal: AbortSignal) {
    const id = grantId();
    set(addGrant(state, turn, { id, request, state: 'pending' }));
    const answer = new Promise<boolean>(resolve => {
      answers.set(id, resolve);
      if (signal.aborted) resolve(false);
      signal.addEventListener('abort', () => resolve(false), { once: true });
    });
    return { id, answer };
  }

  async function applyWrite(turn: string, write: BlockWrite): Promise<WriteResult> {
    const id = writeId();
    set(addWrite(state, turn, { id, write, state: 'applied', retryable: true }));
    const pending = deps.writer.write(write);
    writes.set(id, pending);
    const result = await pending.catch(() => ({
      ok: false as const,
      reason: 'Aplos could not save it.',
    }));
    if (result.ok) set(setWrite(state, id, { undoId: result.undoId }));
    else set(setWrite(state, id, { state: 'refused', reason: result.reason }));
    return result;
  }

  function showWritten(turn: string, write: BlockWrite, undoId: string) {
    const id = writeId();
    set(addWrite(state, turn, { id, write, state: 'applied', retryable: true, undoId }));
    writes.set(id, Promise.resolve({ ok: true, undoId }));
  }

  function toolsFor(turn: string, power: AgentPower, signal: AbortSignal): AgentTools {
    return {
      writeBlock: async write => {
        if (write.kind !== 'panel') return applyWrite(turn, write);
        if (power.kind === 'aplos') {
          const id = writeId();
          set(
            addWrite(state, turn, {
              id,
              write,
              state: 'refused',
              reason: PANEL_NEEDS_CODING_AGENT,
              retryable: false,
            }),
          );
          return { ok: false, reason: PANEL_NEEDS_CODING_AGENT };
        }
        const card = askGrant(
          turn,
          { kind: 'panel', manifest: write.manifest, asked: write.asked },
          signal,
        );
        const yes = await card.answer;
        set(setGrant(state, card.id, { state: yes ? 'granted' : 'declined' }));
        if (!yes) return { ok: false, reason: 'You said not now.' };
        return applyWrite(turn, write);
      },
      confirmWrite: async (write, preview) => {
        const card = askGrant(
          turn,
          { kind: 'write', write, ...(preview?.length ? { preview } : {}) },
          signal,
        );
        const yes = await card.answer;
        set(setGrant(state, card.id, { state: yes ? 'granted' : 'declined' }));
        if (!yes) return { ok: false, reason: signal.aborted ? 'stopped' : 'You said not now.' };
        return applyWrite(turn, write);
      },
      requestAction: async request => {
        const card = askGrant(turn, { kind: 'action', ...request }, signal);
        actions.set(card.id, request);
        const yes = await card.answer;
        if (!yes) {
          set(setGrant(state, card.id, { state: 'declined' }));
          return { ok: false, reason: signal.aborted ? 'stopped' : 'declined' };
        }
        return perform(card.id, request);
      },
    };
  }

  async function perform(id: string, request: IrreversibleRequest): Promise<RequestOutcome> {
    set(setGrant(state, id, { state: 'granted', reason: undefined }));
    const result = await deps.core
      .perform(request.action)
      .catch(() => ({ ok: false as const, reason: 'Aplos could not reach your mail.' }));
    if (!result.ok) set(setGrant(state, id, { state: 'refused', reason: result.reason }));
    return result;
  }

  async function undo(id: string) {
    const line = findWrite(state, id);
    const pending = writes.get(id);
    if (!line || line.state !== 'applied' || !pending) return;
    set(setWrite(state, id, { state: 'undone', reason: undefined }));
    const written = await pending;
    if (!written.ok) return;
    const result = await deps.writer
      .undo(written.undoId)
      .catch(() => ({ ok: false as const, reason: 'Aplos could not reach it.' }));
    if (!result.ok)
      set(setWrite(state, id, { state: 'applied', reason: `Couldn't undo. ${result.reason}` }));
  }

  function apply(turn: string, event: AgentEvent) {
    if (event.type === 'step') set(addStep(state, turn, event.text));
    else if (event.type === 'text') set(addText(state, turn, event.text));
    else showWritten(turn, event.write, event.undoId);
  }

  async function drive(
    turn: string,
    question: string,
    power: AgentPower,
    control: AbortController,
  ) {
    const { signal } = control;
    try {
      const events = deps.runner.run({ question, power, signal }, toolsFor(turn, power, signal));
      for await (const event of events) {
        if (signal.aborted) break;
        apply(turn, event);
      }
      set(finishTurn(state, turn, signal.aborted ? 'stopped' : 'answered'));
    } catch {
      set(finishTurn(state, turn, signal.aborted ? 'stopped' : 'failed'));
    } finally {
      if (running === control) running = undefined;
    }
  }

  return {
    get: () => state,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setField: value => set(setField(state, value)),
    ask: async question => {
      const text = (question ?? state.field).trim();
      if (!text || !state.power || isWorking(state)) return;
      const turn = turnId();
      const control = new AbortController();
      running = control;
      set(startTurn(state, turn, text));
      await drive(turn, text, state.power, control);
    },
    stop: () => running?.abort(),
    undo,
    retryWrite: async id => {
      const line = findWrite(state, id);
      if (!line || line.state !== 'refused' || !line.retryable) return;
      set(setWrite(state, id, { state: 'applied', reason: undefined }));
      const pending = deps.writer.write(line.write);
      writes.set(id, pending);
      const result = await pending.catch(() => ({
        ok: false as const,
        reason: 'Aplos could not save it.',
      }));
      if (result.ok) set(setWrite(state, id, { undoId: result.undoId }));
      else set(setWrite(state, id, { state: 'refused', reason: result.reason }));
    },
    decide: (id, yes) => {
      const card = findGrant(state, id);
      if (card?.state !== 'pending') return;
      answers.get(id)?.(yes);
      answers.delete(id);
    },
    retryGrant: async id => {
      const card = findGrant(state, id);
      const request = actions.get(id);
      if (card?.state !== 'refused' || !request) return;
      await perform(id, request);
    },
    undoNewest: async () => {
      const line = newestUndoable(state);
      if (line) await undo(line.id);
    },
  };
}
