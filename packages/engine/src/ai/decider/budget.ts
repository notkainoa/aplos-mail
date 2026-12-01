import type { AiChatTurn } from '../../ports/ai';
import { localDay } from '../providers';
import type { DailyCap, DeciderUsage } from './types';

/** Usage kept in memory, for tests and the eval; the store-backed one comes with the wiring. */
export function memoryUsage(): DeciderUsage {
  const days = new Map<string, number>();
  return {
    spent: day => days.get(day) ?? 0,
    add: (day, tokens) => {
      days.set(day, (days.get(day) ?? 0) + tokens);
    },
  };
}

/** True while today's spend is under the cap (an uncapped day is always open). */
export function capOpen(cap: DailyCap, usage: DeciderUsage, now: number) {
  return !cap.enabled || usage.spent(localDay(now)) < cap.tokens;
}

/** A turn's tokens; a provider that reports none is counted at about four characters a token. */
export function turnTokens(turn: AiChatTurn, promptChars: number) {
  if (turn.usage) return turn.usage.prompt + turn.usage.completion;
  return Math.ceil((promptChars + turn.content.length) / 4);
}

export function spend(usage: DeciderUsage, now: number, tokens: number) {
  usage.add(localDay(now), tokens);
}
