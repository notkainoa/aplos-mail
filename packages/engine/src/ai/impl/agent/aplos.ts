import type { AiChatMessage, AiChatRequest, AiChatTurn } from '../../host';
import { callMessage } from '../runtime';
import type { AgentEmit } from './events';
import { AGENT_SYSTEM } from './prompt';
import type { AgentToolbox } from './toolbox';

/*
 * Aplos's own sidebar agent (RETHINK.md Part 4 item 2): tool calling through the AI provider layer with the owner's
 * key, which only the backend reads. The loop stops when the model answers without a tool call.
 */

export type AgentChat = (req: Omit<AiChatRequest, 'model'>) => Promise<AiChatTurn>;

export interface AplosAgentInput {
  question: string;
  chat: AgentChat;
  toolbox: AgentToolbox;
  signal: AbortSignal;
  /** Model calls per run before it gives up; default 8. */
  maxRounds?: number;
}

export const TOO_MANY_STEPS = 'That took too many steps, so it stopped. Try a smaller request.';

async function round(
  input: AplosAgentInput,
  messages: AiChatMessage[],
  emit: AgentEmit,
): Promise<boolean> {
  let streamed = false;
  const turn = await input.chat({
    messages,
    tools: input.toolbox.specs,
    toolChoice: 'auto',
    maxTokens: 1_500,
    signal: input.signal,
    onText: delta => {
      streamed = true;
      emit({ type: 'text', text: delta });
    },
  });
  if (!streamed && turn.content) emit({ type: 'text', text: turn.content });
  if (turn.toolCalls.length === 0) return true;
  messages.push({ role: 'assistant', content: turn.content || null, toolCalls: turn.toolCalls });
  for (const call of turn.toolCalls) {
    // Stop wins over the calls still queued in this answer: none of them starts once the run is stopped.
    if (input.signal.aborted) return true;
    const content = await input.toolbox.call(call.name, call.arguments);
    messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content });
  }
  return false;
}

/** One run: emits steps, streamed text, writes and requests; a failure becomes one plain `failed` line. */
export async function runAplosAgent(input: AplosAgentInput, emit: AgentEmit): Promise<void> {
  const messages: AiChatMessage[] = [
    { role: 'system', content: AGENT_SYSTEM },
    { role: 'user', content: input.question },
  ];
  try {
    for (let n = 0; n < (input.maxRounds ?? 8); n++) {
      if (await round(input, messages, emit)) return;
    }
    emit({ type: 'failed', reason: TOO_MANY_STEPS });
  } catch (error) {
    if (!input.signal.aborted) emit({ type: 'failed', reason: callMessage(error).message });
  }
}
