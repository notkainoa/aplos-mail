import type { Match, OneOrMore } from '../types';
import type { Conversation, ResolveOptions } from './types';

export const DAY_MS = 86_400_000;

/** A match compiled once, so a pass over many conversations does no parsing (Part 3 item 33). */
export interface CompiledMatch {
  /** Every fixed field given holds (item 12). */
  fixed: (c: Conversation, now: number) => boolean;
  /** Every fixed field the decider cannot rewrite holds: all but job and kind. */
  fixedFacts: (c: Conversation, now: number) => boolean;
  /** Whether the match gives any fixed field; with AI off a topic-only section has nothing to fall back to. */
  hasFixed: boolean;
  /** Whether the match inspects record fields (`job` or `kind`) that a pending decider pass can rewrite. */
  hasRecordFields: boolean;
  /** The topic in its compared form, when the match has one. */
  topic?: string;
}

export interface TopicResult {
  matched: boolean;
  /** Whether a topic decided it, and if so how sure the record was. */
  sure?: boolean;
}

/** Names compare without case, width or edge spaces. */
export const fold = (value: string) => value.normalize('NFKC').trim().toLowerCase();

const listOf = <T>(value: OneOrMore<T>): readonly T[] =>
  Array.isArray(value) ? (value as readonly T[]) : [value as T];

const setOf = (value: OneOrMore<string>) => new Set(listOf(value).map(fold));

type Test = (c: Conversation, now: number) => boolean;

function jobTest(job: Match['job']): Test | undefined {
  if (job === undefined) return undefined;
  const jobs = new Set<string>(listOf(job));
  return c => jobs.has(c.record.job);
}

function kindTest(kind: Match['kind']): Test | undefined {
  if (kind === undefined) return undefined;
  const kinds = setOf(kind);
  return c => Boolean(c.record.mailKind) && kinds.has(fold(c.record.mailKind ?? ''));
}

/** `news@shop.example` is one address; `shop.example` is that domain and every domain under it. */
export function senderMatches(sender: string, wanted: ReadonlySet<string>) {
  const address = fold(sender);
  if (wanted.has(address)) return true;
  const at = address.lastIndexOf('@');
  if (at < 0) return false;
  const parts = address.slice(at + 1).split('.');
  for (let i = 0; i < parts.length - 1; i++) if (wanted.has(parts.slice(i).join('.'))) return true;
  return false;
}

function senderTest(sender: Match['sender']): Test | undefined {
  if (sender === undefined) return undefined;
  const wanted = setOf(sender);
  return c => senderMatches(c.facts.sender, wanted);
}

function accountTest(account: Match['account']): Test | undefined {
  if (account === undefined) return undefined;
  const wanted = setOf(account);
  return c => wanted.has(fold(c.facts.account));
}

function labelTest(label: Match['label']): Test | undefined {
  if (label === undefined) return undefined;
  const wanted = setOf(label);
  return c => c.facts.labels.some(l => wanted.has(fold(l)));
}

/** Age in days from `now`: newer than N is less than N days old, older than N is more than N days old. */
function dateTest(date: Match['date']): Test | undefined {
  if (date === undefined) return undefined;
  const { newerThanDays: newer, olderThanDays: older } = date;
  return (c, now) => {
    const age = now - c.facts.date;
    if (newer !== undefined && !(age < newer * DAY_MS)) return false;
    return older === undefined || age > older * DAY_MS;
  };
}

function writtenToTest(writtenTo: Match['writtenTo']): Test | undefined {
  if (writtenTo === undefined) return undefined;
  return c => c.facts.writtenTo === writtenTo;
}

function awaitingReplyTest(awaitingReply: Match['awaitingReply']): Test | undefined {
  if (awaitingReply === undefined) return undefined;
  return c => c.facts.awaitingReply === awaitingReply;
}

/** What a match decides: the section mail is in, or an action or treatment that changes or hides it. */
export type MatchUse = 'section' | 'act';

/** Compiles one `match`; an empty match is all mail. */
export function compileMatch(match: Match): CompiledMatch {
  const recordTests = [jobTest(match.job), kindTest(match.kind)].filter(
    (t): t is Test => t !== undefined,
  );
  const factTests = [
    senderTest(match.sender),
    accountTest(match.account),
    labelTest(match.label),
    dateTest(match.date),
    writtenToTest(match.writtenTo),
    awaitingReplyTest(match.awaitingReply),
  ].filter((t): t is Test => t !== undefined);
  const tests = [...recordTests, ...factTests];
  const fixed = (c: Conversation, now: number) => tests.every(t => t(c, now));
  const fixedFacts = (c: Conversation, now: number) => factTests.every(t => t(c, now));
  const hasFixed = tests.length > 0;
  const hasRecordFields = recordTests.length > 0;
  return match.topic === undefined
    ? { fixed, fixedFacts, hasFixed, hasRecordFields }
    : { fixed, fixedFacts, hasFixed, hasRecordFields, topic: fold(match.topic) };
}

/**
 * The topic half of a match. With AI on the record must hold a match for it, sure or unsure; a topic the decider has
 * not checked yet does not match. With AI off the topic cannot be checked, so for safety:
 * - a section falls back to its fixed fields (item 12), and a topic-only section matches nothing;
 * - a rule or treatment with a topic never applies: mail is never acted on or hidden for a topic no one checked.
 */
export function topicHolds(
  compiled: CompiledMatch,
  c: Conversation,
  options: ResolveOptions,
  use: MatchUse,
): TopicResult {
  if (compiled.topic === undefined) return { matched: true };
  if (!options.ai) return { matched: use === 'section' && compiled.hasFixed };
  const found = c.record.topics?.find(t => fold(t.topic) === compiled.topic);
  return found ? { matched: true, sure: found.sure } : { matched: false };
}

/** Whether the conversation is mail like this, fixed fields and topic together (see `topicHolds` for AI off). */
export function matches(
  compiled: CompiledMatch,
  c: Conversation,
  options: ResolveOptions,
  use: MatchUse,
) {
  return compiled.fixed(c, options.now) && topicHolds(compiled, c, options, use).matched;
}
