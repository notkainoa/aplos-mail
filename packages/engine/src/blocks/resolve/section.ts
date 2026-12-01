import type { CompiledBlocks } from './compile';
import { topicHolds } from './match';
import type { Conversation, ResolveOptions, SectionChoice } from './types';

/**
 * The one section a conversation is in (Part 1 item 13, Part 3 item 23): the first match in home order. Topic matches
 * come from the record; with AI off a topic section falls back to its fixed fields, and a topic-only section matches
 * nothing. `null` when no section matches.
 */
export function sectionFor(
  compiled: CompiledBlocks,
  c: Conversation,
  options: ResolveOptions,
): SectionChoice | null {
  for (const section of compiled.sections) {
    if (!section.match.fixed(c, options.now)) continue;
    const topic = topicHolds(section.match, c, options, 'section');
    if (!topic.matched) continue;
    return topic.sure === undefined
      ? { name: section.name }
      : { name: section.name, topicSure: topic.sure };
  }
  return null;
}
