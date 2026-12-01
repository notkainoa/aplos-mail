import type { CliLine } from './cli';

/*
 * The owner's own Claude Code, run unmodified with `claude -p` (plans/next/05-terms-check.md): it signs in by
 * itself, Aplos never touches its sign-in, and only the aplos MCP tools are allowed.
 */

export const CLAUDE = {
  bin: 'claude',
  notInstalled:
    "Claude Code isn't installed on this Mac. Install it and sign in, or pick another way in Settings → AI.",
  signedOut: "Claude Code isn't signed in. Open Terminal, run claude and sign in, then try again.",
  crashed: 'Claude Code stopped before it answered. Try again.',
};

const BUILT_IN = [
  'Bash',
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'Read',
  'Glob',
  'Grep',
  'WebFetch',
  'WebSearch',
  'Task',
  'TodoWrite',
];

/** The `--mcp-config` file's text: the run's endpoint and its bearer token. */
export function claudeConfig(url: string, token: string): string {
  const aplos = { type: 'http', url, headers: { Authorization: `Bearer ${token}` } };
  return JSON.stringify({ mcpServers: { aplos } });
}

export function claudeArgs(configPath: string, tools: readonly string[]): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--strict-mcp-config',
    '--mcp-config',
    configPath,
    '--allowedTools',
    tools.map(name => `mcp__aplos__${name}`).join(','),
    '--disallowedTools',
    BUILT_IN.join(','),
  ];
}

interface ClaudeLine {
  type?: string;
  is_error?: boolean;
  result?: unknown;
  message?: { content?: { type?: string; text?: unknown }[] };
}

const SIGNED_OUT = /log ?in|sign ?in|api key|auth|credential|401/i;

function assistantText(line: ClaudeLine): CliLine {
  const text = (line.message?.content ?? [])
    .filter(part => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text as string)
    .join('');
  return text ? { type: 'text', text } : null;
}

function resultLine(line: ClaudeLine): CliLine {
  if (!line.is_error) return { type: 'done' };
  const said = typeof line.result === 'string' ? line.result : '';
  return { type: 'failed', reason: SIGNED_OUT.test(said) ? CLAUDE.signedOut : CLAUDE.crashed };
}

/** One `stream-json` line: assistant text, or the closing result. */
export function parseClaude(raw: string): CliLine {
  let line: ClaudeLine;
  try {
    line = JSON.parse(raw) as ClaudeLine;
  } catch {
    return null;
  }
  if (line.type === 'assistant') return assistantText(line);
  if (line.type === 'result') return resultLine(line);
  return null;
}
