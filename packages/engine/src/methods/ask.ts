import type { AreaHandlers } from './types';

/**
 * The `ask` area, owned by lane `eng-ai`. Conversation reads and the suggestion list are served here; `Ask/run` and
 * `Ask/decide` lazy-load the agent loop from `ai/impl/` so the neutral engine stays inside its bundle budget.
 */
const i = () => import('../ai/impl/ask');
const agent = () => import('../ai/impl/agent/run');

export const handlers: AreaHandlers<'ask'> = {
  'Ask/run': async (args, ctx) => (await i()).run(args, ctx),
  'Ask/cancel': async (args, ctx) => (await i()).cancel(args, ctx),
  'Ask/decide': async (args, ctx) => (await i()).decide(args, ctx),
  'Ask/suggestions': async (args, ctx) => (await i()).suggestions(args, ctx),
  'Agent/run': async (args, ctx) => (await agent()).agentRun(args, ctx),
  'Agent/stop': async (args, ctx) => (await agent()).agentStop(args, ctx),
  'Agent/write': async (args, ctx) => (await agent()).agentWrite(args, ctx),
  'Agent/undo': async (args, ctx) => (await agent()).agentUndo(args, ctx),
  'Conversation/get': async (args, ctx) => (await i()).conversationGet(args, ctx),
  'Conversation/destroy': async (args, ctx) => (await i()).conversationDestroy(args, ctx),
};
