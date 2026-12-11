import type { Input, Output } from '@aplos/contract';
import { principalOf } from '@aplos/contract/access';
import type { MethodContext } from '../../../methods/types';
import type { EngineServices } from '../../../runtime/services';
import { hexId } from '../../../sync/connect-sessions';
import { runBlockTool, undoBlockWrite, type BlockToolDeps } from '../block-tool/tool';
import { interactiveModel } from '../gate';
import { callMessage, meteredChat } from '../runtime';
import { runAplosAgent } from './aplos';
import type { AgentEvent } from './events';
import { maskQuestion, storeMail } from './mail';
import { cliPrompt } from './prompt';
import { createToolbox, type AgentToolbox } from './toolbox';

/*
 * `Agent/run`, `Agent/stop`, `Agent/write` and `Agent/undo`: the sidebar agent behind the contract. The CLI runners
 * are the host's (`host/ai/agent`), reached through the AI transport the host bound; the block tool writes through
 * what `useBlockTool` was given, else the running block loader (`services.blocks`). Undo ids live in memory for this
 * engine's life.
 */

export const NO_BLOCKS = "Settings changes aren't available yet.";
const NO_CLI =
  "Claude Code and Codex aren't available in this build. Pick Aplos's agent in Settings → AI.";

/** What the host's transport adds for the coding agents (`host/ai/agent`'s `runCliAgent`). */
export interface AgentCliHost {
  agentCli(
    kind: 'claudeCode' | 'codex',
    input: {
      prompt: string;
      toolbox: AgentToolbox;
      signal: AbortSignal;
      emit: (e: { type: 'text'; text: string } | { type: 'failed'; reason: string }) => void;
    },
  ): Promise<void>;
}

interface AgentState {
  blocks?: BlockToolDeps;
  undos: Map<string, Map<string, string>>;
  runOwners: Map<string, string>;
}

export const MAX_UNDOS_PER_OWNER = 100;
const states = new WeakMap<EngineServices, AgentState>();

function stateOf(services: EngineServices): AgentState {
  let state = states.get(services);
  if (!state) states.set(services, (state = { undos: new Map(), runOwners: new Map() }));
  return state;
}

/** The host's block files and checks, for `write_block`; until it calls this, writes are refused plainly. */
export function useBlockTool(services: EngineServices, deps: BlockToolDeps | undefined): void {
  stateOf(services).blocks = deps;
}

async function blocksOf(services: EngineServices): Promise<BlockToolDeps | undefined> {
  const given = stateOf(services).blocks;
  if (given) return given;
  const user = services.blockFiles?.user;
  const service = user ? await services.blocks?.open().catch(() => undefined) : undefined;
  return service && user ? { loader: service.loader, user } : undefined;
}

function keepUndo(services: EngineServices, undo: string, owner: string): string {
  const id = hexId(services.randomBytes, 'undo');
  const { undos } = stateOf(services);
  let owned = undos.get(owner);
  if (!owned) {
    owned = new Map();
    undos.set(owner, owned);
  }
  owned.set(id, undo);
  for (const old of owned.keys()) {
    if (owned.size <= MAX_UNDOS_PER_OWNER) break;
    owned.delete(old);
  }
  return id;
}

const CHANGE = new Map<string, 'create' | 'update' | 'delete'>([
  ['create', 'create'],
  ['edit', 'update'],
  ['delete', 'delete'],
]);

/** The block a `write_block` call named, for its `wrote` frame. */
function wroteOf(raw: string): {
  kind: string;
  name: string;
  title?: string;
  change: 'create' | 'update' | 'delete';
} {
  try {
    const args = JSON.parse(raw) as {
      action?: unknown;
      kind?: unknown;
      name?: unknown;
      block?: { title?: unknown };
    };
    const kind = typeof args.kind === 'string' ? args.kind : 'section';
    const name = kind === 'home' ? 'home' : typeof args.name === 'string' ? args.name : '';
    const title =
      typeof args.block?.title === 'string' ? oneLine(args.block.title, 100) : undefined;
    const action = typeof args.action === 'string' ? args.action : '';
    return {
      kind,
      name,
      ...(title ? { title } : {}),
      change: CHANGE.get(action) ?? 'update',
    };
  } catch {
    return { kind: 'section', name: '', change: 'update' };
  }
}

/** A held write as its card needs it: the block it names and the whole file `Agent/write` writes on your yes. */
/** The most preview lines a confirm frame carries. */
const PREVIEW_LINES = 8;

function confirmOf(raw: string, lines: string[] = []) {
  const { block } = JSON.parse(raw) as { block?: unknown };
  const preview = lines
    .map(text => oneLine(text, 300))
    .filter(Boolean)
    .slice(0, PREVIEW_LINES);
  return {
    ...wroteOf(raw),
    ...(preview.length > 0 ? { preview } : {}),
    ...(block === undefined ? {} : { block }),
  };
}

/** A frame's line fields take one line: a title the schema allows with a line break still fits. */
const oneLine = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

function frameOf(services: EngineServices, event: AgentEvent, lastWrite: string, owner: string) {
  if (event.type === 'step')
    return {
      kind: 'step',
      step: { id: hexId(services.randomBytes, 'step'), text: event.text, state: 'done' },
    };
  if (event.type === 'text') return { kind: 'text', delta: event.text };
  if (event.type === 'failed')
    return {
      kind: 'error',
      problem: { reasonCode: 'ai.failed', message: event.reason.slice(0, 1_000) },
    };
  if (event.type === 'request') return { kind: 'request', request: event.request };
  if (event.type === 'confirm')
    return { kind: 'confirm', confirm: confirmOf(event.args, event.preview) };
  const undoId = event.undo === undefined ? {} : { undoId: keepUndo(services, event.undo, owner) };
  return { kind: 'wrote', wrote: { line: event.line, ...undoId, ...wroteOf(lastWrite) } };
}

function cliHost(services: EngineServices): AgentCliHost | undefined {
  const transport = services.ai.transport() as Partial<AgentCliHost>;
  return typeof transport.agentCli === 'function' ? (transport as AgentCliHost) : undefined;
}

function progress(ctx: MethodContext, runId: string, frame: Record<string, unknown>): void {
  try {
    ctx.services.frames.emit(
      { frame: 'progress', runId, source: 'agent', ...frame } as never,
      ctx.connectionId,
    );
  } catch {
    /* a dying bus must not reject the detached run */
  }
}

/** The run's toolbox: write_block refused plainly with no block files, and each write's args kept for its frame. */
function runToolbox(
  services: EngineServices,
  blocks: BlockToolDeps | undefined,
  emit: (event: AgentEvent, lastWrite: string) => void,
): AgentToolbox {
  let lastWrite = '{}';
  let chain: Promise<unknown> = Promise.resolve();
  const toolbox = createToolbox({
    blocks,
    noBlocksReason: NO_BLOCKS,
    mail: storeMail(services),
    emit: event => emit(event, lastWrite),
  });
  return {
    specs: toolbox.specs,
    call: (name, raw) => {
      const next = chain.then(() => {
        if (name === 'write_block') lastWrite = raw;
        return toolbox.call(name, raw);
      });
      chain = next.catch(() => undefined);
      return next;
    },
  };
}

async function drive(
  ctx: MethodContext,
  args: Input<'Agent/run'>,
  runId: string,
  owner: string,
  signal: AbortSignal,
) {
  const { services } = ctx;
  const emit = (event: AgentEvent, lastWrite = '{}') =>
    progress(ctx, runId, frameOf(services, event, lastWrite, owner));
  try {
    const toolbox = runToolbox(services, await blocksOf(services), emit);
    const question = await maskQuestion(services, args.question);
    if (signal.aborted) return;
    if (args.power === 'aplos') {
      const model = interactiveModel(services, 'ask', { withMail: true });
      const chat = (req: Parameters<typeof meteredChat>[2]) =>
        meteredChat(services, { feature: 'ask', model, lane: 'interactive' }, { ...req, signal });
      await runAplosAgent({ question, chat, toolbox, signal }, emit);
    } else {
      const host = cliHost(services);
      if (!host) emit({ type: 'failed', reason: NO_CLI });
      else
        await host.agentCli(args.power, {
          prompt: cliPrompt(question),
          toolbox,
          signal,
          emit,
        });
    }
  } catch (error) {
    if (!signal.aborted) emit({ type: 'failed', reason: callMessage(error).message });
  } finally {
    stateOf(services).runOwners.delete(runId);
    services.ai.release(runId);
    progress(ctx, runId, { kind: 'done' });
  }
}

export function agentRun(args: Input<'Agent/run'>, ctx: MethodContext): Output<'Agent/run'> {
  const owner = principalOf(ctx.caller);
  const runId = hexId(ctx.services.randomBytes, 'agent');
  stateOf(ctx.services).runOwners.set(runId, owner);
  const signal = ctx.services.ai.track(runId);
  void drive(ctx, args, runId, owner, signal);
  return { runId };
}

export function agentStop(args: Input<'Agent/stop'>, ctx: MethodContext): Output<'Agent/stop'> {
  const owner = principalOf(ctx.caller);
  const state = stateOf(ctx.services);
  if (state.runOwners.get(args.runId) !== owner) return { stopped: false };
  return { stopped: ctx.services.ai.cancel(args.runId) };
}

export async function agentWrite(
  args: Input<'Agent/write'>,
  ctx: MethodContext,
): Promise<Output<'Agent/write'>> {
  const owner = principalOf(ctx.caller);
  const blocks = await blocksOf(ctx.services);
  if (!blocks) return { ok: false, reason: NO_BLOCKS };
  const result = await runBlockTool(JSON.stringify(args), blocks);
  if (!result.ok) return { ok: false, reason: result.reason };
  const undoId =
    result.undo === undefined ? {} : { undoId: keepUndo(ctx.services, result.undo, owner) };
  return { ok: true, line: result.line, ...undoId };
}

export async function agentUndo(
  args: Input<'Agent/undo'>,
  ctx: MethodContext,
): Promise<Output<'Agent/undo'>> {
  const owner = principalOf(ctx.caller);
  const state = stateOf(ctx.services);
  const owned = state.undos.get(owner);
  const undo = owned?.get(args.undoId);
  const blocks = undo !== undefined ? await blocksOf(ctx.services) : undefined;
  if (undo === undefined || !blocks) return { ok: false, reason: 'There is nothing to undo.' };
  const result = await undoBlockWrite(undo, blocks);
  if (result.ok) {
    owned?.delete(args.undoId);
    if (owned && owned.size === 0) state.undos.delete(owner);
  }
  return result.ok ? { ok: true, line: result.line } : { ok: false, reason: result.reason };
}
