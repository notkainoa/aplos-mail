/*
 * What the host's coding-agent runners need from the engine's sidebar agent (packages/engine/src/ai/impl/agent):
 * its toolbox, which emits writes and requests on its own, and a sink for the lines a CLI adds. Same shapes as the
 * engine's, kept here because the engine's agent folder is not a package export yet.
 */

export interface AgentToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AgentToolbox {
  specs: AgentToolSpec[];
  call(name: string, args: string): Promise<string>;
}

/** What a CLI run adds to the sidebar; steps, writes and requests come from the toolbox. */
export type CliEvent = { type: 'text'; text: string } | { type: 'failed'; reason: string };

export type CliAgent = 'claudeCode' | 'codex';

export interface CliRunInput {
  /** The whole prompt (the engine's `cliPrompt`). */
  prompt: string;
  toolbox: AgentToolbox;
  signal: AbortSignal;
  emit: (event: CliEvent) => void;
}
