import type { CompiledBlocks } from './compile';
import { rulesFor } from './rules';
import { sectionFor } from './section';
import { treatmentFor } from './treatment';
import type { Conversation, Resolution, ResolveOptions } from './types';

/** The section, the treatment and the rules for one conversation, from compiled blocks. */
export function resolveConversation(
  compiled: CompiledBlocks,
  c: Conversation,
  options: ResolveOptions,
): Resolution {
  return {
    section: sectionFor(compiled, c, options),
    treatment: treatmentFor(compiled, c, options),
    rules: rulesFor(compiled, c, options),
  };
}
