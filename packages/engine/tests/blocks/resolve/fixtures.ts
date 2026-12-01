import type { RuleBlock, SectionBlock, TreatmentBlock } from '../../../src/blocks/types';
import type {
  BlockOrigin,
  Conversation,
  ConversationFacts,
  Loaded,
  LoadedBlocks,
  RecordFields,
  ResolveOptions,
} from '../../../src/blocks/resolve';

export const NOW = Date.UTC(2026, 10, 30, 12);
export const DAY = 86_400_000;
export const AI_ON: ResolveOptions = { ai: true, now: NOW };
export const AI_OFF: ResolveOptions = { ai: false, now: NOW };

/** A made-up conversation: an update from a shop, one day old, to a test account. */
export function conv(
  record: Partial<RecordFields> = {},
  facts: Partial<ConversationFacts> = {},
): Conversation {
  return {
    record: { job: 'update', ...record },
    facts: {
      sender: 'orders@shop.example',
      account: 'me@home.test',
      labels: [],
      date: NOW - DAY,
      writtenTo: false,
      awaitingReply: false,
      ...facts,
    },
  };
}

export const loaded = <B extends SectionBlock | TreatmentBlock | RuleBlock>(
  name: string,
  block: B,
  origin: BlockOrigin = 'ours',
): Loaded<B> => ({
  name,
  origin,
  block,
});

export function blocks(parts: {
  home?: readonly string[];
  sections?: readonly Loaded<SectionBlock>[];
  treatments?: readonly Loaded<TreatmentBlock>[];
  rules?: readonly Loaded<RuleBlock>[];
}): LoadedBlocks {
  return {
    home: { sections: parts.home ?? (parts.sections ?? []).map(s => s.name) },
    sections: parts.sections ?? [],
    treatments: parts.treatments ?? [],
    rules: parts.rules ?? [],
  };
}

/** Our default sections (RETHINK.md Part 1 item 3, Part 2), from fixed fields only. */
export const DEFAULT_SECTIONS: readonly Loaded<SectionBlock>[] = [
  loaded('needsYou', { title: 'Needs you', match: { job: 'ask' } }),
  loaded('updates', { title: 'Updates', match: { job: 'update' } }),
  loaded('newPeople', { title: 'New people', match: { job: 'newPerson' } }),
  loaded('newsletters', { title: 'Newsletters', match: { job: 'read' } }),
  loaded('records', { title: 'Receipts and records', match: { job: 'record' } }),
  loaded('everythingElse', { title: 'Everything else', match: { job: 'other' } }),
];
