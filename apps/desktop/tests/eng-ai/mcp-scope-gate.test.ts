/**
 * Hostile scope gate tests for the MCP loopback HTTP JSON-RPC endpoint (`host/ai/agent/mcp.ts`):
 * - Prototype-key and unlisted RPC methods are denied by default (-32601).
 * - Malformed / non-object JSON-RPC payloads are rejected with 400 (-32600), never 500.
 * - Prototype-key tool names and smuggled arguments fail closed through the toolbox chokepoint.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startMcp } from '../../src/host/ai/agent/mcp';
import type { AgentToolbox } from '../../src/host/ai/agent/ports';

const PROTO_KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'] as const;

async function postJson(url: string, token: string, rawBody: string) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: rawBody,
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

test('MCP endpoint denies unlisted and prototype-key RPC methods and malformed payloads', async t => {
  const calls: [string, string][] = [];
  const toolbox: AgentToolbox = {
    specs: [],
    call: async (name, args) => {
      calls.push([name, args]);
      return `Refused. There is no tool named ${name}.`;
    },
  };
  const mcp = await startMcp(toolbox);
  t.after(() => mcp.close());

  for (const method of [...PROTO_KEYS, 'tools/execute', 'resources/read', 'admin/grant', '']) {
    const { status, json } = await postJson(
      mcp.url,
      mcp.token,
      JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name: 'write_block' } }),
    );
    assert.equal(status, 200);
    assert.deepEqual(json.error, { code: -32601, message: 'Method not found' });
  }
  assert.deepEqual(calls, [], 'unlisted or prototype RPC methods must never reach toolbox.call');

  for (const badBody of ['null', '[]', '"hello"', '42', 'true']) {
    const { status, json } = await postJson(mcp.url, mcp.token, badBody);
    assert.equal(status, 400);
    assert.deepEqual(json.error, { code: -32600, message: 'Invalid Request' });
  }

  // tools/call with non-object arguments or prototype tool name returns isError: true safely.
  const protoCall = await postJson(
    mcp.url,
    mcp.token,
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: '__proto__', arguments: ['bad'] },
    }),
  );
  assert.equal(protoCall.status, 200);
  assert.equal((protoCall.json.result as { isError?: boolean }).isError, true);
});
