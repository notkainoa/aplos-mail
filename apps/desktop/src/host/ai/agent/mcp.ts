import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentToolbox } from './ports';

/*
 * The agent's tools for one coding-agent run, as a Model Context Protocol server over streamable HTTP (JSON
 * answers, no event stream): loopback only, a fresh bearer token per run, no browser origin, only this run's
 * toolbox, closed when the run ends.
 */

export interface McpEndpoint {
  url: string;
  token: string;
  close(): Promise<void>;
}

const MAX_BODY = 4 * 1024 * 1024;
const PROTOCOL = '2025-06-18';

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function body(req: IncomingMessage): Promise<string | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function reply(res: ServerResponse, status: number, payload?: unknown): void {
  if (payload === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
}

type McpHandler = (
  toolbox: AgentToolbox,
  params: Record<string, unknown> | undefined,
) => Promise<unknown> | unknown;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidRpcId(value: unknown): value is string | number | null {
  return (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function isValidRpcEnvelope(value: unknown): value is RpcRequest {
  if (!isPlainObject(value)) return false;
  if (!Object.hasOwn(value, 'jsonrpc') || value.jsonrpc !== '2.0') return false;
  if (!Object.hasOwn(value, 'method') || typeof value.method !== 'string') return false;
  if (Object.hasOwn(value, 'id') && !isValidRpcId(value.id)) return false;
  if (Object.hasOwn(value, 'params') && value.params !== undefined && !isPlainObject(value.params))
    return false;
  return true;
}

function own(obj: Record<string, unknown> | undefined, key: string): unknown {
  return obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Single deny-by-default JSON-RPC method table for the MCP endpoint (Map avoids prototype keys). */
const MCP_METHODS = new Map<string, McpHandler>([
  [
    'initialize',
    (_toolbox, params) => {
      const asked = own(params, 'protocolVersion');
      return {
        protocolVersion: typeof asked === 'string' ? asked : PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'aplos', version: '1' },
      };
    },
  ],
  ['ping', () => ({})],
  [
    'tools/list',
    toolbox => ({
      tools: toolbox.specs.map(s => ({
        name: s.name,
        description: s.description,
        inputSchema: s.parameters,
      })),
    }),
  ],
  [
    'tools/call',
    async (toolbox, params) => {
      const name = own(params, 'name');
      if (typeof name !== 'string') return undefined;
      const args = own(params, 'arguments');
      const rawArgs = isPlainObject(args) ? JSON.stringify(args) : '{}';
      const text = await toolbox.call(name, rawArgs);
      return { content: [{ type: 'text', text }], isError: text.startsWith('Refused.') };
    },
  ],
]);

async function answer(toolbox: AgentToolbox, msg: RpcRequest): Promise<unknown> {
  const method = Object.hasOwn(msg, 'method') ? msg.method : undefined;
  const handler = typeof method === 'string' ? MCP_METHODS.get(method) : undefined;
  const rawParams = Object.hasOwn(msg, 'params') ? msg.params : undefined;
  const params = isPlainObject(rawParams) ? rawParams : undefined;
  const id = Object.hasOwn(msg, 'id') ? (msg.id ?? null) : null;
  const value = handler ? await handler(toolbox, params) : undefined;
  if (value === undefined)
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: 'Method not found' },
    };
  return { jsonrpc: '2.0', id, result: value };
}

function allowed(req: IncomingMessage, token: string, host: string): number {
  if (req.headers.origin !== undefined) return 403;
  if (req.headers.host !== host) return 403;
  return same(req.headers.authorization ?? '', `Bearer ${token}`) ? 0 : 401;
}

async function handle(
  toolbox: AgentToolbox,
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  host: string,
) {
  const refused = allowed(req, token, host);
  if (refused) return reply(res, refused);
  if (req.url !== '/mcp') return reply(res, 404);
  if (req.method === 'DELETE') return reply(res, 200);
  if (req.method !== 'POST') return reply(res, 405);
  const text = await body(req);
  if (text === null) return reply(res, 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return reply(res, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
  }
  if (!isValidRpcEnvelope(parsed)) {
    return reply(res, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    });
  }
  if (!Object.hasOwn(parsed, 'id') || parsed.id === undefined) return reply(res, 202);
  return reply(res, 200, await answer(toolbox, parsed));
}

/** Starts the endpoint on 127.0.0.1 and a free port. */
export async function startMcp(toolbox: AgentToolbox): Promise<McpEndpoint> {
  const token = randomBytes(32).toString('hex');
  let host = '';
  const server = createServer((req, res) => {
    handle(toolbox, req, res, token, host).catch(() => reply(res, 500));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `http://${host}/mcp`,
    token,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
