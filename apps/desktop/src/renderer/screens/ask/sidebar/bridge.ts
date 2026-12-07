/**
 * The sidebar agent over the engine (S7c): `Agent/run` starts a run on Aplos's agent, Claude Code or Codex, and its
 * `progress` frames (`source: 'agent'`) come back as the runner's events. The engine writes the blocks and keeps
 * the keys; the renderer only sees lines, Undo ids and the requests it must ask you about.
 */
import type { Client } from '@aplos/contract/client';
import type {
  AgentEvent,
  AgentRunInput,
  AgentRunner,
  AgentTools,
  BlockWrite,
  BlockKind,
  BlockWriter,
  IrreversibleCore,
  IrreversibleRequest,
  WriteChange,
} from './ports';

/** The slice of the typed client the sidebar needs. */
export type AgentClient = Pick<Client, 'subscribe'> & {
  readonly api: { readonly agent: Client['api']['agent'] };
};

/** Panels are written by the panel host, not the block tool. */
export const PANELS_NOT_YET = 'Panels are not ready yet.';
/** Until the core performs these from the sidebar, a yes still changes nothing. */
export const IRREVERSIBLE_NOT_YET =
  "Aplos can't do this from the sidebar yet. Nothing was sent or deleted.";

type AgentProgress = {
  runId: string;
  kind: string;
  step?: { text: string };
  delta?: string;
  wrote?: {
    line: string;
    undoId?: string;
    kind: string;
    name: string;
    title?: string;
    change: string;
  };
  confirm?: {
    kind: string;
    name: string;
    title?: string;
    change: string;
    preview?: string[];
    block?: unknown;
  };
  request?: IrreversibleRequest;
  problem?: { reasonCode: string; message?: string };
};

function agentProgress(frame: unknown): AgentProgress | null {
  const f = frame as { frame?: string; source?: string };
  return f.frame === 'progress' && f.source === 'agent' ? (frame as AgentProgress) : null;
}

/** A tiny async queue: frames go in as they arrive, the run reads them in order. */
function frameQueue<T>() {
  const items: T[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  const poke = () => {
    wake?.();
    wake = undefined;
  };
  return {
    push(item: T) {
      items.push(item);
      poke();
    },
    end() {
      ended = true;
      poke();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length > 0) yield items.shift()!;
        else if (ended) return;
        else await new Promise<void>(resolve => (wake = resolve));
      }
    },
  };
}

/** A held write as the card and `Agent/write` need it. */
function confirmed(c: NonNullable<AgentProgress['confirm']>): BlockWrite {
  return {
    kind: c.kind as Exclude<BlockKind, 'panel'>,
    name: c.name,
    change: c.change as WriteChange,
    ...(c.title ? { title: c.title } : {}),
    ...(c.block === undefined ? {} : { body: c.block }),
  };
}

/** Opens one card after the one before it is answered, so every card gets its own yes or no. */
type CardQueue = (open: () => Promise<unknown>) => void;

function cardQueue(): CardQueue {
  let last: Promise<unknown> = Promise.resolve();
  return open => {
    last = last.then(open, open);
  };
}

function eventOf(p: AgentProgress, tools: AgentTools, cards: CardQueue): AgentEvent | null {
  if (p.kind === 'step' && p.step) return { type: 'step', text: p.step.text };
  if (p.kind === 'text' && p.delta) return { type: 'text', text: p.delta };
  if (p.kind === 'error' && p.problem)
    return { type: 'text', text: p.problem.message ?? 'Aplos could not answer that.' };
  const { request, confirm } = p;
  if (p.kind === 'request' && request) cards(() => tools.requestAction(request));
  if (p.kind === 'confirm' && confirm)
    cards(() => tools.confirmWrite(confirmed(confirm), confirm.preview));
  if (p.kind !== 'wrote' || !p.wrote) return null;
  const { line, undoId, kind, name, title, change } = p.wrote;
  if (!undoId) return { type: 'text', text: line };
  const write = {
    kind: kind as Exclude<BlockKind, 'panel'>,
    name,
    change: change as WriteChange,
    ...(title ? { title } : {}),
  };
  return { type: 'wrote', write, undoId };
}

async function* runOverBridge(
  client: AgentClient,
  input: AgentRunInput,
  tools: AgentTools,
): AsyncIterable<AgentEvent> {
  const queue = frameQueue<AgentProgress>();
  const cards = cardQueue();
  const early: AgentProgress[] = [];
  let runId: string | undefined;
  const unsubscribe = client.subscribe(frame => {
    const p = agentProgress(frame);
    if (!p) return;
    if (runId === undefined) early.push(p);
    else if (p.runId === runId) queue.push(p);
  });
  const stop = () => {
    if (runId !== undefined) void client.api.agent.stop({ runId }).catch(() => undefined);
    queue.end();
  };
  input.signal.addEventListener('abort', stop, { once: true });
  try {
    const started = await client.api.agent.run({
      question: input.question,
      power: input.power.kind,
    });
    runId = started.runId;
    for (const p of early) if (p.runId === runId) queue.push(p);
    if (input.signal.aborted) stop();
    for await (const p of queue) {
      if (p.kind === 'done') break;
      const event = eventOf(p, tools, cards);
      if (event) yield event;
    }
  } finally {
    unsubscribe();
    input.signal.removeEventListener('abort', stop);
  }
}

/** The runner the sidebar uses in the app: every run goes through the engine. */
export function bridgeRunner(client: AgentClient): AgentRunner {
  return { run: (input, tools) => runOverBridge(client, input, tools) };
}

const ACTION = { create: 'create', update: 'edit', delete: 'delete' } as const;

/** Retry and Undo through the engine's block tool. */
export function bridgeWriter(client: AgentClient): BlockWriter {
  return {
    write: async write => {
      if (write.kind === 'panel') return { ok: false, reason: PANELS_NOT_YET };
      const out = await client.api.agent.write({
        action: ACTION[write.change],
        kind: write.kind,
        name: write.name,
        ...(write.body === undefined ? {} : { block: write.body }),
      });
      if (out.ok && out.undoId) return { ok: true, undoId: out.undoId };
      return { ok: false, reason: out.reason ?? 'Aplos could not save it.' };
    },
    undo: async undoId => {
      const out = await client.api.agent.undo({ undoId });
      return out.ok
        ? { ok: true }
        : { ok: false, reason: out.reason ?? 'Aplos could not undo it.' };
    },
  };
}

/** Send, forward and delete forever from the sidebar: not wired to the core yet, so a yes says so plainly. */
export function refusingCore(): IrreversibleCore {
  return { perform: async () => ({ ok: false, reason: IRREVERSIBLE_NOT_YET }) };
}
