import type { CliLine } from './cli';

/*
 * The owner's own Codex, run headless with `codex exec --json` on its own sign-in, in a read-only sandbox in an
 * empty folder, with the run's aplos MCP endpoint added for this run only. The token goes in an environment
 * variable, never on the command line.
 */

export const CODEX = {
  bin: 'codex',
  tokenEnv: 'APLOS_AGENT_MCP_TOKEN',
  notInstalled:
    "Codex isn't installed on this Mac. Install it and sign in, or pick another way in Settings → AI.",
  signedOut: "Codex isn't signed in. Open Terminal, run codex login, then try again.",
  crashed: 'Codex stopped before it answered. Try again.',
};

export function codexArgs(url: string): string[] {
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--color',
    'never',
    '-c',
    `mcp_servers.aplos.url=${JSON.stringify(url)}`,
    '-c',
    `mcp_servers.aplos.bearer_token_env_var=${JSON.stringify(CODEX.tokenEnv)}`,
    '-',
  ];
}

interface CodexLine {
  type?: string;
  message?: unknown;
  error?: { message?: unknown };
  item?: { type?: string; text?: unknown };
}

const SIGNED_OUT = /log ?in|sign ?in|api key|auth|401|unauthori[sz]ed/i;

function failed(said: unknown): CliLine {
  const text = typeof said === 'string' ? said : '';
  return { type: 'failed', reason: SIGNED_OUT.test(text) ? CODEX.signedOut : CODEX.crashed };
}

/** One `--json` line: the agent's message, the end of the turn, or why it failed. */
export function parseCodex(raw: string): CliLine {
  let line: CodexLine;
  try {
    line = JSON.parse(raw) as CodexLine;
  } catch {
    return null;
  }
  if (line.type === 'item.completed' && line.item?.type === 'agent_message')
    return typeof line.item.text === 'string' && line.item.text
      ? { type: 'text', text: line.item.text }
      : null;
  if (line.type === 'turn.completed') return { type: 'done' };
  if (line.type === 'turn.failed') return failed(line.error?.message);
  if (line.type === 'error') return failed(line.message);
  return null;
}
