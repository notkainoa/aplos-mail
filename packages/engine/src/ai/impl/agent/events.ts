import type { IrreversibleAction } from '@aplos/contract/panels/manifest';
import type { PanelAction } from '@aplos/contract/panels/protocol';
import type { BlockUndo } from '../block-tool/tool';

/*
 * What one sidebar-agent run tells the sidebar (RETHINK.md Part 4 items 1 and 2). A write already happened and
 * carries its Undo; a send, forward or delete forever is only ever a request the sidebar turns into a card, and
 * nothing in a runner performs it.
 */

export type IrreversibleOp = Extract<PanelAction, { op: IrreversibleAction }>;

/** A card the sidebar shows before the core does anything: the action, what it is about and one plain detail. */
export interface AgentRequest {
  action: IrreversibleOp;
  target: string;
  detail: string;
}

export type AgentEvent =
  | { type: 'step'; text: string }
  | { type: 'text'; text: string }
  | { type: 'wrote'; line: string; undo: BlockUndo }
  | { type: 'request'; request: AgentRequest }
  | { type: 'failed'; reason: string };

export type AgentEmit = (event: AgentEvent) => void;
