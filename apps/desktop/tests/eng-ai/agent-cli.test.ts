import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findCli, runCliAgent, type AgentToolbox, type CliEvent } from '../../src/host/ai/agent';
import { startMcp } from '../../src/host/ai/agent/mcp';
import { createAiHost } from '../../src/host/ai/index';

/*
 * The sidebar agent on the owner's own Claude Code or Codex, with fake CLIs (scripts on PATH) that talk to the
 * run's MCP endpoint the way the real ones do. Nothing here reaches Claude, Codex or any AI provider.
 */

/** A fake CLI: records its args and environment names, calls the MCP tools, then prints `FAKE_MODE`'s lines. */
const FAKE = `
const fs = require('node:fs');
const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE ?? 'ok';
const claude = require('node:path').basename(process.argv[1]) === 'claude';
const prompt = fs.readFileSync(0, 'utf8');
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, env: Object.keys(process.env), prompt }));
function endpoint() {
  if (!claude) {
    const url = JSON.parse(args[args.indexOf('-c') + 1].split('=').slice(1).join('='));
    return { url, token: process.env.APLOS_AGENT_MCP_TOKEN };
  }
  const server = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.aplos;
  return { url: server.url, token: server.headers.Authorization.slice(7) };
}
async function rpc(id, method, params) {
  const { url, token } = endpoint();
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return (await res.json()).result;
}
const out = line => process.stdout.write(JSON.stringify(line) + '\\n');
(async () => {
  if (mode === 'hang') return setInterval(() => {}, 1000);
  if (mode === 'crash') process.exit(3);
  if (mode === 'signedOut') {
    out(claude ? { type: 'result', is_error: true, result: 'Invalid API key · Please run /login' } : { type: 'turn.failed', error: { message: '401 Unauthorized' } });
    process.exit(1);
  }
  await rpc(1, 'initialize', { protocolVersion: '2025-06-18' });
  const list = await rpc(2, 'tools/list', {});
  const write = await rpc(3, 'tools/call', { name: 'write_block', arguments: { name: 'soccer' } });
  await rpc(4, 'tools/call', { name: 'ask_to_send', arguments: { draftId: 'draft-1' } });
  const said = 'Tools ' + list.tools.map(t => t.name).join(',') + '. ' + write.content[0].text;
  if (claude) {
    out({ type: 'system', subtype: 'init' });
    out({ type: 'assistant', message: { content: [{ type: 'text', text: said }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: said });
  } else {
    out({ type: 'thread.started' });
    out({ type: 'item.completed', item: { type: 'agent_message', text: said } });
    out({ type: 'turn.completed' });
  }
})();
`;

async function fakeBin() {
  const dir = await mkdtemp(join(tmpdir(), 'fake-cli-'));
  for (const name of ['claude', 'codex']) {
    const file = join(dir, name);
    await writeFile(file, `#!${process.execPath}\n${FAKE}`);
    await chmod(file, 0o755);
  }
  return dir;
}

function fakeToolbox(emit: (e: unknown) => void) {
  const calls: { name: string; args: string }[] = [];
  const toolbox: AgentToolbox = {
    specs: [
      { name: 'write_block', description: 'w', parameters: { type: 'object' } },
      { name: 'ask_to_send', description: 's', parameters: { type: 'object' } },
    ],
    async call(name, args) {
      calls.push({ name, args });
      if (name === 'write_block') emit({ type: 'wrote', line: 'New section Soccer. Undo' });
      if (name === 'ask_to_send')
        emit({ type: 'request', action: { op: 'send', draftId: 'draft-1' } });
      return name === 'write_block' ? 'New section Soccer.' : 'Asked the user.';
    },
  };
  return { toolbox, calls };
}

async function run(
  kind: 'claudeCode' | 'codex',
  mode: string,
  opts: { path?: string; signal?: AbortSignal } = {},
) {
  const bin = opts.path ?? (await fakeBin());
  const log = join(bin, 'log.json');
  const events: unknown[] = [];
  const { toolbox, calls } = fakeToolbox(e => void events.push(e));
  const env = {
    PATH: bin,
    HOME: bin,
    FAKE_MODE: mode,
    FAKE_LOG: log,
    ANTHROPIC_API_KEY: 'k',
    GROQ_API_KEY: 'k',
  };
  await runCliAgent(
    kind,
    {
      prompt: 'You are the sidebar agent.\nThe user asks:\nmake a soccer section',
      toolbox,
      signal: opts.signal ?? new AbortController().signal,
      emit: (e: CliEvent) => void events.push(e),
    },
    { env, home: bin, extraDirs: [] },
  );
  const seen = await readFile(log, 'utf8').then(
    text => JSON.parse(text) as { args: string[]; env: string[]; prompt: string },
    () => null,
  );
  return { events, calls, seen };
}

for (const kind of ['claudeCode', 'codex'] as const) {
  test(`${kind}: the CLI calls the aplos tools over MCP and its answer streams back`, async () => {
    const { events, calls, seen } = await run(kind, 'ok');
    assert.deepEqual(
      calls.map(c => c.name),
      ['write_block', 'ask_to_send'],
    );
    assert.deepEqual(events, [
      { type: 'wrote', line: 'New section Soccer. Undo' },
      { type: 'request', action: { op: 'send', draftId: 'draft-1' } },
      { type: 'text', text: 'Tools write_block,ask_to_send. New section Soccer.' },
    ]);
    assert.match(seen!.prompt, /make a soccer section/);
    assert.ok(
      !seen!.env.includes('ANTHROPIC_API_KEY') && !seen!.env.includes('GROQ_API_KEY'),
      'no Aplos key reaches the CLI',
    );
  });

  test(`${kind}: a signed-out CLI and a crash each give one plain reason`, async () => {
    const out = await run(kind, 'signedOut');
    const name = kind === 'claudeCode' ? 'Claude Code' : 'Codex';
    assert.deepEqual(out.events.length, 1);
    assert.match(
      (out.events[0] as { reason: string }).reason,
      new RegExp(`^${name} isn't signed in\\.`),
    );
    const crash = await run(kind, 'crash');
    assert.deepEqual(crash.events, [
      { type: 'failed', reason: `${name} stopped before it answered. Try again.` },
    ]);
  });

  test(`${kind}: not installed gives a plain reason`, async () => {
    const empty = await mkdtemp(join(tmpdir(), 'no-cli-'));
    const { events } = await run(kind, 'ok', { path: empty });
    const name = kind === 'claudeCode' ? 'Claude Code' : 'Codex';
    assert.deepEqual(events, [
      {
        type: 'failed',
        reason: `${name} isn't installed on this Mac. Install it and sign in, or pick another way in Settings → AI.`,
      },
    ]);
  });

  test(`${kind}: Stop ends a run that would hang, quietly`, async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    const { events } = await run(kind, 'hang', { signal: stop.signal });
    assert.deepEqual(events, []);
  });
}

test('claude runs headless with only the aplos tools; codex in a read-only sandbox with the token off the command line', async () => {
  const claude = await run('claudeCode', 'ok');
  const args = claude.seen!.args;
  assert.ok(args.includes('-p') && args.includes('--strict-mcp-config'));
  assert.equal(
    args[args.indexOf('--allowedTools') + 1],
    'mcp__aplos__write_block,mcp__aplos__ask_to_send',
  );
  assert.match(args[args.indexOf('--disallowedTools') + 1]!, /Bash/);
  const codex = await run('codex', 'ok');
  assert.deepEqual(codex.seen!.args.slice(0, 2), ['exec', '--json']);
  assert.equal(codex.seen!.args[codex.seen!.args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(codex.seen!.env.includes('APLOS_AGENT_MCP_TOKEN'));
  assert.ok(!codex.seen!.args.some(a => /[0-9a-f]{64}/.test(a)), 'the token is not an argument');
});

test('findCli looks in PATH, then the usual install folders under home', async () => {
  const bin = await fakeBin();
  assert.equal(
    await findCli('claude', { env: { PATH: bin }, home: '/nowhere', extraDirs: [] }),
    join(bin, 'claude'),
  );
  const home = await mkdtemp(join(tmpdir(), 'home-'));
  assert.equal(await findCli('claude', { env: { PATH: '' }, home, extraDirs: [] }), null);
});

test('the MCP endpoint refuses a wrong token, a browser origin and a wrong host, and closes', async () => {
  const { toolbox } = fakeToolbox(() => {});
  const mcp = await startMcp(toolbox);
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const post = (headers: Record<string, string>) =>
    fetch(mcp.url, { method: 'POST', headers, body });
  assert.equal((await post({ authorization: 'Bearer nope' })).status, 401);
  assert.equal(
    (await post({ authorization: `Bearer ${mcp.token}`, origin: 'https://site.example' })).status,
    403,
  );
  const ok = await post({ authorization: `Bearer ${mcp.token}` });
  assert.equal(ok.status, 200);
  const list = (await ok.json()) as { result: { tools: { name: string; inputSchema: unknown }[] } };
  assert.deepEqual(
    list.result.tools.map(t => t.name),
    ['write_block', 'ask_to_send'],
  );
  const unknown = await post({ authorization: `Bearer ${mcp.token}` }).then(() =>
    fetch(mcp.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${mcp.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list' }),
    }),
  );
  assert.equal(((await unknown.json()) as { error: { code: number } }).error.code, -32601);
  await mcp.close();
  await assert.rejects(post({ authorization: `Bearer ${mcp.token}` }));
});

test("the AI host offers the coding agents only with the owner's home, and runs them on the fake CLI", async () => {
  const bin = await fakeBin();
  const env = { PATH: bin, HOME: bin, FAKE_MODE: 'text', FAKE_LOG: join(bin, 'log.json') };
  assert.equal(createAiHost({ fetch: globalThis.fetch, env }).agentCli, undefined);
  const host = createAiHost({ fetch: globalThis.fetch, env, home: bin, agent: { extraDirs: [] } });
  const events: unknown[] = [];
  const { toolbox } = fakeToolbox(e => void events.push(e));
  await host.agentCli!('codex', {
    prompt: 'The user asks:\nhello',
    toolbox,
    signal: new AbortController().signal,
    emit: e => void events.push(e),
  });
  assert.ok(events.length > 0, 'the fake CLI answered through the host');
});
