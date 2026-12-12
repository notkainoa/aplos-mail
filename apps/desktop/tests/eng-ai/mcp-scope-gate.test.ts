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
  assert.deepEqual(
    calls,
    [['__proto__', '{}']],
    'non-object arguments must be sanitized to an empty JSON object',
  );

  // Invalid JSON-RPC 2.0 envelopes (missing jsonrpc, wrong version, missing/non-string method, invalid id)
  // are rejected with HTTP 400 -32600 rather than returning 202 or dispatching.
  const badEnvelopes = [
    {},
    { method: 'ping', id: 1 },
    { jsonrpc: '1.0', method: 'ping', id: 1 },
    { jsonrpc: '2.0', id: 1 },
    { jsonrpc: '2.0', method: 42, id: 1 },
    { jsonrpc: '2.0', method: 'ping', id: { nested: true } },
    { jsonrpc: '2.0', method: 'ping', id: ['bad'] },
    { jsonrpc: '2.0', method: 'ping', id: true },
    { jsonrpc: '2.0', method: 'initialize', id: 1, params: null },
    { jsonrpc: '2.0', method: 'tools/list', id: 1, params: [] },
    { jsonrpc: '2.0', method: 'tools/list', id: 1, params: 'bad' },
  ];
  for (const envelope of badEnvelopes) {
    const { status, json } = await postJson(mcp.url, mcp.token, JSON.stringify(envelope));
    assert.equal(status, 400, JSON.stringify(envelope));
    assert.deepEqual(json.error, { code: -32600, message: 'Invalid Request' });
  }
  const overflowId = await postJson(
    mcp.url,
    mcp.token,
    '{"jsonrpc":"2.0","method":"ping","id":1e400}',
  );
  assert.equal(overflowId.status, 400);
  assert.deepEqual(overflowId.json.error, { code: -32600, message: 'Invalid Request' });
  assert.equal(calls.length, 1, 'invalid envelopes must never reach toolbox.call');

  // Valid JSON-RPC 2.0 notification (no id) returns 202.
  const notification = await fetch(mcp.url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${mcp.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  assert.equal(notification.status, 202);
});
