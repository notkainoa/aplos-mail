/**
 * Stand-ins until the engine's block writer and the panel host land on next: an in-memory block folder with Undo, a
 * core that records what it performed, and a scripted agent. Tests and the preview use these; nothing real is read
 * or sent.
 */
import { blockLabel } from './lines';
import type {
  ActionResult,
  AgentEvent,
  AgentRunInput,
  AgentRunner,
  AgentTools,
  BlockWrite,
  BlockWriter,
  IrreversibleCore,
  IrreversibleOp,
  UndoResult,
  WriteResult,
} from './ports';

export interface FakeBlockWriter extends BlockWriter {
  /** The folder as it stands: `section/soccer` to the write that made it. */
  files: Map<string, BlockWrite>;
  /** Refuse the next write with this reason. */
  refuseNext: (reason: string) => void;
}

function fileKey(write: BlockWrite): string {
  return `${write.kind}/${write.name}`;
}

export function fakeBlockWriter(seed: readonly BlockWrite[] = []): FakeBlockWriter {
  const files = new Map<string, BlockWrite>(seed.map(write => [fileKey(write), write]));
  const history = new Map<string, { key: string; before: BlockWrite | undefined }>();
  let refusal: string | undefined;
  let n = 0;

  async function write(next: BlockWrite): Promise<WriteResult> {
    const key = fileKey(next);
    if (refusal) {
      const reason = refusal;
      refusal = undefined;
      return { ok: false, reason };
    }
    if (next.change === 'create' && files.has(key))
      return { ok: false, reason: `There is already one called ${blockLabel(next)}.` };
    n += 1;
    const undoId = `undo-${n}`;
    history.set(undoId, { key, before: files.get(key) });
    if (next.change === 'delete') files.delete(key);
    else files.set(key, next);
    return { ok: true, undoId };
  }

  async function undo(undoId: string): Promise<UndoResult> {
    const entry = history.get(undoId);
    if (!entry) return { ok: false, reason: 'It was already undone.' };
    history.delete(undoId);
    if (entry.before) files.set(entry.key, entry.before);
    else files.delete(entry.key);
    return { ok: true };
  }

  return {
    files,
    write,
    undo,
    refuseNext: reason => {
      refusal = reason;
    },
  };
}

export interface FakeCore extends IrreversibleCore {
  performed: IrreversibleOp[];
  refuseNext: (reason: string) => void;
}

export function fakeCore(): FakeCore {
  const performed: IrreversibleOp[] = [];
  let refusal: string | undefined;
  async function perform(action: IrreversibleOp): Promise<ActionResult> {
    if (refusal) {
      const reason = refusal;
      refusal = undefined;
      return { ok: false, reason };
    }
    performed.push(action);
    return { ok: true };
  }
  return {
    performed,
    perform,
    refuseNext: reason => {
      refusal = reason;
    },
  };
}

/** One scripted reply: streams events and may call the tools, as Claude Code, Codex or Aplos's agent would. */
export type Script = (input: AgentRunInput, tools: AgentTools) => AsyncGenerator<AgentEvent>;

/** An agent that runs `script` for every question. */
export function scriptedAgent(script: Script): AgentRunner {
  return { run: (input, tools) => script(input, tools) };
}
