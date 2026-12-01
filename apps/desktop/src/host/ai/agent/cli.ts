import { spawn as nodeSpawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { CliEvent } from './ports';

/*
 * Runs one coding-agent CLI headless: the prompt goes in on stdin, one JSON event per stdout line comes out and is
 * read by the CLI's own parser. Its stderr is never read into a message, and Stop kills it.
 */

export type CliLine = CliEvent | { type: 'done' } | null;

export interface CliSpec {
  bin: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  prompt: string;
  parse: (line: string) => CliLine;
  /** The reason shown when the CLI exits without saying why. */
  crashed: string;
  /** A hang guard for the whole run; default 10 minutes. */
  timeoutMs?: number;
}

export type Spawn = typeof nodeSpawn;

const KEY_NAMES = /_API_KEY$|^APLOS_/;

/** The CLI's environment: the owner's own, without any AI key Aplos reads, so it runs on its own sign-in. */
export function cliEnv(
  env: NodeJS.ProcessEnv,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) if (!KEY_NAMES.test(name)) out[name] = value;
  return { ...out, ...extra };
}

function readLines(spec: CliSpec, stdout: NodeJS.ReadableStream, emit: (e: CliEvent) => void) {
  let ended = false;
  let failed = false;
  const lines = createInterface({ input: stdout });
  lines.on('line', line => {
    const event = spec.parse(line);
    if (event === null || ended) return;
    if (event.type === 'done') {
      ended = true;
      return;
    }
    if (event.type === 'failed') failed = true;
    emit(event);
  });
  return {
    closed: new Promise(resolve => lines.once('close', resolve)),
    state: () => ({ ended, failed }),
  };
}

/** Resolves when the CLI is gone; a non-zero exit with no reason of its own becomes `crashed`. */
export async function runCli(
  spec: CliSpec,
  signal: AbortSignal,
  emit: (event: CliEvent) => void,
  spawn: Spawn = nodeSpawn,
): Promise<void> {
  if (signal.aborted) return;
  const child = spawn(spec.bin, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const kill = () => child.kill('SIGTERM');
  const timer = setTimeout(kill, spec.timeoutMs ?? 10 * 60_000);
  signal.addEventListener('abort', kill, { once: true });
  child.stderr.resume();
  child.stdin.on('error', () => undefined);
  child.stdin.end(spec.prompt);
  const lines = readLines(spec, child.stdout, emit);
  const code = await new Promise<number | null>(resolve => {
    child.once('error', () => resolve(-1));
    child.once('close', exit => resolve(exit));
  });
  await lines.closed;
  clearTimeout(timer);
  signal.removeEventListener('abort', kill);
  const { failed } = lines.state();
  if (!signal.aborted && code !== 0 && !failed) emit({ type: 'failed', reason: spec.crashed });
}
