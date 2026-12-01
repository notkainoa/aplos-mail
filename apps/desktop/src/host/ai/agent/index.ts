import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE, claudeArgs, claudeConfig, parseClaude } from './claude';
import { cliEnv, runCli, type CliSpec, type Spawn } from './cli';
import { CODEX, codexArgs, parseCodex } from './codex';
import { findCli, type FindDeps } from './find';
import { startMcp, type McpEndpoint } from './mcp';
import type { CliAgent, CliRunInput } from './ports';

/*
 * The sidebar agent on the owner's own Claude Code or Codex (RETHINK.md Part 4 item 2, lane eng-ai). The CLI gets
 * the agent's tools over a loopback MCP endpoint for this run only; writes and requests come back through the
 * toolbox, and no tool sends, forwards or deletes for good.
 */

export interface AgentHostDeps extends FindDeps {
  /** Where each run's empty working folder goes; default the OS temp folder. */
  tmpDir?: string;
  spawn?: Spawn;
  timeoutMs?: number;
}

export type { AgentToolbox, CliAgent, CliEvent, CliRunInput } from './ports';
export { findCli } from './find';

async function claudeSpec(dir: string, mcp: McpEndpoint, input: CliRunInput, deps: AgentHostDeps) {
  const config = join(dir, 'mcp.json');
  await writeFile(config, claudeConfig(mcp.url, mcp.token), { mode: 0o600 });
  return {
    args: claudeArgs(
      config,
      input.toolbox.specs.map(spec => spec.name),
    ),
    env: cliEnv(deps.env),
    parse: parseClaude,
    crashed: CLAUDE.crashed,
  };
}

function codexSpec(mcp: McpEndpoint, deps: AgentHostDeps) {
  return {
    args: codexArgs(mcp.url),
    env: cliEnv(deps.env, { [CODEX.tokenEnv]: mcp.token }),
    parse: parseCodex,
    crashed: CODEX.crashed,
  };
}

/** One run on the owner's CLI; a missing CLI or a failed run ends with one plain `failed` line. */
export async function runCliAgent(
  kind: CliAgent,
  input: CliRunInput,
  deps: AgentHostDeps,
): Promise<void> {
  const copy = kind === 'claudeCode' ? CLAUDE : CODEX;
  const bin = await findCli(copy.bin, deps);
  if (bin === null) {
    input.emit({ type: 'failed', reason: copy.notInstalled });
    return;
  }
  const dir = await mkdtemp(join(deps.tmpDir ?? tmpdir(), 'aplos-agent-'));
  await chmod(dir, 0o700);
  const mcp = await startMcp(input.toolbox);
  try {
    const parts =
      kind === 'claudeCode' ? await claudeSpec(dir, mcp, input, deps) : codexSpec(mcp, deps);
    const spec: CliSpec = {
      bin,
      cwd: dir,
      prompt: input.prompt,
      timeoutMs: deps.timeoutMs,
      ...parts,
    };
    await runCli(spec, input.signal, input.emit, deps.spawn);
  } finally {
    await mcp.close();
    await rm(dir, { recursive: true, force: true });
  }
}
