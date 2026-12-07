import type { CompiledBlocks } from './compile';
import { fold } from './match';
import { sectionFor } from './section';
import { treatmentFor } from './treatment';
import type { Conversation, ResolveOptions, SectionChoice, TreatmentChoice } from './types';

export interface RematchItem {
  /** The caller's id for the conversation; given back as is. */
  id: string;
  conversation: Conversation;
}

/**
 * A conversation whose section or treatment moves. A `null` section has no block that matches: keep the stored one. A
 * `null` treatment has no block that matches, so the email is shown in full: a stored shape that hid or shortened it
 * no longer applies. A brief whose facts the record does not hold yet is shown in full until they are copied (Part 1
 * item 6).
 */
export interface RematchChange {
  id: string;
  section: SectionChoice | null;
  treatment: TreatmentChoice | null;
}

/** A conversation the slow speed must look at again with a model (item 33). */
export interface SlowItem {
  id: string;
  /** Topics whose fixed fields hold but which the record has not checked yet. */
  topics: readonly string[];
  /** Its treatment is a brief whose facts the record does not hold yet. */
  facts: boolean;
}

export interface RematchResult {
  changes: readonly RematchChange[];
  slow: readonly SlowItem[];
}

function moved(c: Conversation, section: SectionChoice | null, treatment: TreatmentChoice | null) {
  if (section && section.name !== c.record.section) return true;
  const shape = treatment?.shape ?? 'full';
  return c.record.treatment != null && shape !== c.record.treatment;
}

/** Every compiled block that carries a `match`, in the order redo checks them. */
export function matchableBlocks(compiled: CompiledBlocks) {
  return [...compiled.sections, ...compiled.treatments, ...compiled.rules];
}

/** Whether any compiled block carries a `topic` match (which waits for the slow AI pass). */
export function hasTopicMatch(compiled: CompiledBlocks): boolean {
  return matchableBlocks(compiled).some(block => block.match.topic !== undefined);
}

/** Topics of blocks whose fixed fields hold, which the record has no match for, sure or unsure. */
function uncheckedTopics(compiled: CompiledBlocks, c: Conversation, now: number) {
  const checked = new Set((c.record.topics ?? []).map(t => fold(t.topic)));
  const out = new Set<string>();
  for (const block of matchableBlocks(compiled)) {
    const topic = block.match.topic;
    if (topic !== undefined && !checked.has(topic) && block.match.fixed(c, now)) out.add(topic);
  }
  return [...out];
}

function factsMissing(c: Conversation, treatment: TreatmentChoice | null) {
  if (treatment?.shape !== 'brief' || !treatment.facts) return false;
  const held = new Set((c.record.facts ?? []).map(f => fold(f.name)));
  return treatment.facts.some(name => !held.has(fold(name)));
}

/** A short version must be complete, or the email is not shortened (Part 1 item 6). */
function shownInFull({ name, origin }: TreatmentChoice): TreatmentChoice {
  return { name, origin, shape: 'full' };
}

/**
 * The fast speed of item 33: after a block file changes, every conversation is matched again on its fixed fields and
 * the topic matches its record already holds, with no model. Returns the conversations that move and those the slow
 * speed must check. A correction (`decidedBy: 'you'`) always wins, so its section and treatment never move here.
 */
export function rematchFixed(
  compiled: CompiledBlocks,
  items: readonly RematchItem[],
  options: ResolveOptions,
): RematchResult {
  const changes: RematchChange[] = [];
  const slow: SlowItem[] = [];
  for (const { id, conversation: c } of items) {
    const matched = treatmentFor(compiled, c, options);
    const missing = factsMissing(c, matched);
    const treatment = matched && missing ? shownInFull(matched) : matched;
    const topics = options.ai ? uncheckedTopics(compiled, c, options.now) : [];
    const facts = options.ai && missing;
    if (topics.length > 0 || facts) slow.push({ id, topics, facts });
    if (c.record.decidedBy === 'you') continue;
    const section = sectionFor(compiled, c, options);
    if (moved(c, section, treatment)) changes.push({ id, section, treatment });
  }
  return { changes, slow };
}
