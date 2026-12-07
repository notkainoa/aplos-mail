/** Settings → AI's Sorting row (RETHINK.md Part 1 item 10): the one feature Settings may hold no choice for. */
import type { Settings } from '../../data';
import type { AiFeature } from '../../ui/props';

/** Sorting's choice when Settings has none (the engine's default): Groq, which runs the DECISIONS.md pair. */
export const DEFAULT_SORTING = { provider: 'groq', model: 'openai/gpt-oss-20b' } as const;

/** A feature's stored choice; Sorting may be absent, which is its default. */
export function choiceOf(
  features: Settings['ai']['features'],
  feature: AiFeature,
): { provider: string; model: string } {
  return features[feature] ?? DEFAULT_SORTING;
}
