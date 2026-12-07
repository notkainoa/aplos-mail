import type { IrreversibleAction } from '@aplos/contract/panels/manifest';
import type { PanelAction } from '@aplos/contract/panels/protocol';

/*
 * What one sidebar-agent run tells the sidebar (RETHINK.md Part 4 items 1 and 2). A write already happened and
 * carries its Undo, unless the run had read an email: then it is a card that waits for your yes. A send, forward or
 * delete forever is only ever a request the sidebar turns into a card, and nothing in a runner performs it.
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
  /** `undo` is the block loader's history entry for the line's Undo; absent when it cannot be undone. */
  | { type: 'wrote'; line: string; undo?: string }
  /** A checked `write_block` call (its raw arguments) held for your yes, because the run had read an email. */
  | { type: 'confirm'; args: string; preview?: string[] }
  | { type: 'request'; request: AgentRequest }
  | { type: 'failed'; reason: string };

export type AgentEmit = (event: AgentEvent) => void;
