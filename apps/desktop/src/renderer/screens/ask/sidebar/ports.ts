/**
 * The sidebar agent's ports (RETHINK Part 4 items 1 to 3, Part 3 items 8 and 27). The agent answers and customises:
 * for now it writes settings blocks only, and every write is undoable, so it just happens and shows one plain line
 * with Undo. Sending, forwarding and deleting forever cannot be undone, so the agent can only ask for them; the core
 * performs one only after you say yes. The engine's block writer is being built in another lane: this is the small
 * shape this screen needs from it, and `fakes.ts` stands in until it lands.
 */
import type { IrreversibleAction, PanelManifest } from '@aplos/contract/panels/manifest';
import type { PanelAction, PanelGrant } from '@aplos/contract/panels/protocol';

/** Which settings block a write touches (`home` is `home.json`, the order of Home). */
export type BlockKind = 'section' | 'treatment' | 'rule' | 'theme' | 'keys' | 'panel' | 'home';

/** What a write does to the file. */
export type WriteChange = 'create' | 'update' | 'delete';

interface WriteBase {
  /** The file name without `.json` (`soccer`). */
  name: string;
  /** What Home and Settings call it (`Soccer`); the name when absent. */
  title?: string;
  change: WriteChange;
  /** The block's JSON as the agent wrote it; the engine checks it. */
  body?: unknown;
}

/** One settings block the agent wants to write. A panel carries its manifest and the access it asks for. */
export type BlockWrite =
  | (WriteBase & { kind: Exclude<BlockKind, 'panel'> })
  | (WriteBase & { kind: 'panel'; manifest: PanelManifest; asked: PanelGrant });

/** The engine applied the write and can take it back with `undoId`, or refused it with a plain reason. */
export type WriteResult = { ok: true; undoId: string } | { ok: false; reason: string };

/** The engine's answer to Undo. */
export type UndoResult = { ok: true } | { ok: false; reason: string };

/** The engine tool that writes settings blocks (another lane builds it). */
export interface BlockWriter {
  write: (write: BlockWrite) => Promise<WriteResult>;
  undo: (undoId: string) => Promise<UndoResult>;
}

/** An action you cannot undo, in the panel protocol's own shape. */
export type IrreversibleOp = Extract<PanelAction, { op: IrreversibleAction }>;

/** What the agent asks to do, with the words the confirmation card shows. */
export interface IrreversibleRequest {
  action: IrreversibleOp;
  /** What it acts on (`Reply to Jordan Park`). */
  target: string;
  /** One plain line on what happens (`To jordan@school.example`). */
  detail: string;
}

/** The core's answer after you said yes. */
export type ActionResult = { ok: true } | { ok: false; reason: string };

/** The core performs an irreversible action; the sidebar calls it only after your yes. */
export interface IrreversibleCore {
  perform: (action: IrreversibleOp) => Promise<ActionResult>;
}

/** What powers the agent: your Claude Code or Codex (your subscription), or Aplos's agent with your API key. */
export type AgentPower =
  { kind: 'claudeCode' } | { kind: 'codex' } | { kind: 'aplos'; provider: string; model?: string };

/** How an irreversible request ended. */
export type RequestOutcome = { ok: true } | { ok: false; reason: 'declined' | 'stopped' | string };

/** The tools the agent gets. It has no other way to change anything. */
export interface AgentTools {
  writeBlock: (write: BlockWrite) => Promise<WriteResult>;
  /** A settings write held for your yes because the run read an email; written only if you say yes. */
  confirmWrite: (write: BlockWrite, preview?: readonly string[]) => Promise<WriteResult>;
  requestAction: (request: IrreversibleRequest) => Promise<RequestOutcome>;
}

/** What the agent streams back while it works. */
export type AgentEvent =
  | { type: 'step'; text: string }
  | { type: 'text'; text: string }
  /** A write the engine already made for a runner that writes there (the bridge): shown at once with its Undo. */
  | { type: 'wrote'; write: BlockWrite; undoId: string };

export interface AgentRunInput {
  question: string;
  power: AgentPower;
  signal: AbortSignal;
}

/** Claude Code, Codex or Aplos's agent, behind one shape. */
export interface AgentRunner {
  run: (input: AgentRunInput, tools: AgentTools) => AsyncIterable<AgentEvent>;
}

/** What a grant card asks: an action you cannot undo, the access a new panel wants, or a settings change made after reading your mail. */
export type GrantRequestCard =
  | ({ kind: 'action' } & IrreversibleRequest)
  /** `preview` says what the block really does (`Archives mail from shop.example`), whatever its title says. */
  | { kind: 'write'; write: BlockWrite; preview?: readonly string[] }
  | { kind: 'panel'; manifest: PanelManifest; asked: PanelGrant };
