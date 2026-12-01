import type { RecordWrite, Treatment } from '../../ai/record';
import type { HomeOrder, RuleAction, RuleBlock, SectionBlock, TreatmentBlock } from '../types';

/** Ours ship inside the app; yours live in the data folder (RETHINK.md Part 3 item 28). */
export type BlockOrigin = 'yours' | 'ours';

/** One loaded block: its file name, where it came from and its body. Names are unique per kind. */
export interface Loaded<B> {
  name: string;
  origin: BlockOrigin;
  block: B;
}

/** Every settings block the resolver reads, already loaded and checked. */
export interface LoadedBlocks {
  home: HomeOrder;
  sections: readonly Loaded<SectionBlock>[];
  treatments: readonly Loaded<TreatmentBlock>[];
  rules: readonly Loaded<RuleBlock>[];
}

/** The record fields the resolver reads (Part 3 item 31): the job and kind decide, the rest is compared against. */
export type RecordFields = Pick<RecordWrite, 'job'> &
  Partial<
    Pick<RecordWrite, 'mailKind' | 'topics' | 'section' | 'treatment' | 'facts' | 'decidedBy'>
  >;

/** The conversation's fixed facts besides job and kind (Part 3 item 12), taken from its newest email. */
export interface ConversationFacts {
  /** The sender's bare address, such as `news@shop.example`. */
  sender: string;
  /** The account's address. */
  account: string;
  labels: readonly string[];
  /** When the newest email arrived, in epoch milliseconds. */
  date: number;
  /** Whether you have written to the sender. */
  writtenTo: boolean;
  /** You sent the last email and nobody has answered (the record's reply status is `awaitingReply`). */
  awaitingReply: boolean;
}

export interface Conversation {
  record: RecordFields;
  facts: ConversationFacts;
}

export interface ResolveOptions {
  /** With AI off no topic can be checked; see `topicHolds` for what a match with a topic does then (item 12). */
  ai: boolean;
  /** Epoch milliseconds that date matches count from. */
  now: number;
}

export interface SectionChoice {
  name: string;
  /** Whether the conversation's topic match was sure; absent when no topic decided it. */
  topicSure?: boolean;
}

export interface TreatmentChoice {
  name: string;
  origin: BlockOrigin;
  shape: Treatment;
  /** For a brief: the facts it must show. */
  facts?: readonly string[];
}

/** One action to run, with every rule that asked for it. */
export interface RuleRun {
  action: RuleAction;
  rules: readonly string[];
}

/** A clashing pair (item 25): both are skipped and named in Settings. */
export interface RuleClash {
  a: RuleRun;
  b: RuleRun;
}

export interface RulesOutcome {
  run: readonly RuleRun[];
  clashes: readonly RuleClash[];
}

export interface Resolution {
  section: SectionChoice | null;
  /** `null` when no treatment matches: the email is shown in full. */
  treatment: TreatmentChoice | null;
  rules: RulesOutcome;
}
