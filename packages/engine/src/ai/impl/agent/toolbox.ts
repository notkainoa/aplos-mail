import type { AiToolSpec } from '../../host';
import { BLOCK_TOOL, runBlockTool, toolReply, type BlockToolDeps } from '../block-tool/tool';
import type { AgentEmit, IrreversibleOp } from './events';
import type { AgentMail, MailHit } from './mail';

/*
 * The sidebar agent's tools, the same for Aplos's own agent and for a coding agent over MCP: write_block, two
 * read-only mail tools, and three ask_to_* tools that only put a card in front of you. No tool sends, forwards or
 * deletes anything for good; the core does that after your yes.
 */

export interface AgentToolbox {
  specs: AiToolSpec[];
  /** Runs one tool from the model's raw JSON arguments and answers the text the model reads back. */
  call(name: string, args: string): Promise<string>;
}

export interface ToolboxDeps {
  blocks: BlockToolDeps;
  mail: AgentMail;
  emit: AgentEmit;
}

const ID = { type: 'string', minLength: 1, maxLength: 1_000 };
const ADDRESS = { type: 'string', pattern: '^[^@\\s]+@[^@\\s]+$', maxLength: 320 };
const ASKED =
  'This only asks: the user sees a card in the sidebar and nothing happens until they say yes. Do not ask twice, ' +
  'and do not say it is done.';

function spec(name: string, description: string, properties: Record<string, unknown>): AiToolSpec {
  return {
    name,
    description,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: Object.keys(properties),
      properties,
    },
  };
}

export const AGENT_TOOLS: AiToolSpec[] = [
  BLOCK_TOOL,
  spec('search_mail', "Search the user's mail. Answers up to 8 messages, newest first.", {
    query: { type: 'string', minLength: 1, maxLength: 500 },
  }),
  spec(
    'read_thread',
    'Read the latest messages of one conversation, by the threadId search_mail gave.',
    {
      threadId: ID,
    },
  ),
  spec('ask_to_send', `Ask the user to send one of their drafts. ${ASKED}`, { draftId: ID }),
  spec('ask_to_forward', `Ask the user to forward a conversation. ${ASKED}`, {
    conversationId: ID,
    to: { type: 'array', minItems: 1, maxItems: 50, items: ADDRESS },
  }),
  spec('ask_to_delete_forever', `Ask the user to delete a conversation for good. ${ASKED}`, {
    conversationId: ID,
  }),
];

const STEPS: Record<string, string> = {
  write_block: 'Changing your settings',
  search_mail: 'Searching your mail',
  read_thread: 'Reading a conversation',
};

function parse(args: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(args);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= 1_000 ? value : null;

function quoted(list: MailHit[]): string {
  if (list.length === 0) return 'No matching mail.';
  return list
    .map(hit => {
      const date = hit.date === undefined ? '' : `\nDate: ${new Date(hit.date).toISOString()}`;
      return `threadId: ${hit.threadId}\nFrom: ${hit.from}\nSubject: ${hit.subject}${date}\n\n${hit.text}`;
    })
    .join('\n\n---\n\n');
}

function recipients(value: unknown): { address: string }[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) return null;
  const valid = value.every(
    a => typeof a === 'string' && /^[^@\s]+@[^@\s]+$/.test(a) && a.length <= 320,
  );
  return valid ? (value as string[]).map(address => ({ address })) : null;
}

/** The action an ask_to_* call names, or why it cannot be one. */
export function askedAction(name: string, args: Record<string, unknown>): IrreversibleOp | string {
  if (name === 'ask_to_send') {
    const draftId = text(args.draftId);
    return draftId ? { op: 'send', draftId } : 'draftId is required.';
  }
  const conversationId = text(args.conversationId);
  if (!conversationId) return 'conversationId is required.';
  if (name === 'ask_to_delete_forever') return { op: 'deleteForever', conversationId };
  const to = recipients(args.to);
  return to ? { op: 'forward', conversationId, to } : 'to must list 1 to 50 email addresses.';
}

async function ask(
  deps: ToolboxDeps,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const action = askedAction(name, args);
  if (typeof action === 'string') return `Refused. ${action}`;
  const summary = await deps.mail.describe(action);
  if (summary === null) return 'Refused. There is no such draft or conversation.';
  deps.emit({ type: 'request', request: { action, ...summary } });
  return 'Asked the user. Nothing happens until they say yes in the sidebar.';
}

async function writeBlock(deps: ToolboxDeps, args: string): Promise<string> {
  const result = await runBlockTool(args, deps.blocks);
  if (result.ok) deps.emit({ type: 'wrote', line: result.line, undo: result.undo });
  return toolReply(result);
}

async function run(deps: ToolboxDeps, name: string, args: string): Promise<string> {
  if (name === 'write_block') return writeBlock(deps, args);
  const parsed = parse(args);
  if (parsed === null) return 'Refused. The arguments are not a JSON object.';
  if (name === 'search_mail') {
    const query = text(parsed.query);
    return query ? quoted(await deps.mail.search(query)) : 'Refused. query is required.';
  }
  if (name === 'read_thread') {
    const threadId = text(parsed.threadId);
    return threadId ? quoted(await deps.mail.read(threadId)) : 'Refused. threadId is required.';
  }
  return ask(deps, name, parsed);
}

export function createToolbox(deps: ToolboxDeps): AgentToolbox {
  const names = new Set(AGENT_TOOLS.map(tool => tool.name));
  return {
    specs: AGENT_TOOLS,
    async call(name, args) {
      if (!names.has(name)) return `Refused. There is no tool named ${name.slice(0, 64)}.`;
      const step = STEPS[name];
      if (step) deps.emit({ type: 'step', text: step });
      return run(deps, name, args);
    },
  };
}
