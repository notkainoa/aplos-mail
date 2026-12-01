import type { CompiledBlocks } from './compile';
import { matches } from './match';
import type { Conversation, ResolveOptions, TreatmentChoice } from './types';

/**
 * How much of the conversation you see (item 24): of the matching treatments, yours beat ours, then the more visible
 * shape wins (full > brief > line > hidden); a tie left after that goes to the first by name. With AI off
 * a treatment with a topic never applies, so mail is never hidden for a topic no one checked. `null` when none match.
 */
export function treatmentFor(
  compiled: CompiledBlocks,
  c: Conversation,
  options: ResolveOptions,
): TreatmentChoice | null {
  const found = compiled.treatments.find(t => matches(t.match, c, options, 'act'));
  if (!found) return null;
  const { name, origin, shape, facts } = found;
  return facts ? { name, origin, shape, facts } : { name, origin, shape };
}
