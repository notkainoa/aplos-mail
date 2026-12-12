import type { ModelRef } from '@aplos/contract';
import type { Job } from '../jobs';
import { fromPerson, JOB_SECTION, type RecordWrite, type Treatment } from '../record';
import { askedTopics, copiedFacts, numbersCopied, type ModelAnswer } from './answer';
import {
  backstopFacts,
  extractItemFacts,
  unseenEmails,
  verificationSource,
  type StructuredExtractResult,
} from './structured';
import type { DeciderItem, MatchedTreatment, Placement } from './types';

/** Our default shapes per job when no treatment block matches (RETHINK.md Part 1 item 3). */
export const DEFAULT_SHAPE: Readonly<Record<Job, Treatment>> = {
  ask: 'line',
  update: 'line',
  read: 'full',
  newPerson: 'full',
  record: 'hidden',
  other: 'hidden',
};

/** A person's email shorter than this is never shortened (Part 1 item 7). */
export const SHORT_PERSON_CHARS = 300;

const HIDDEN_SIDE = new Set<Job>(['record', 'other']);

/** The text the short version and the copied facts must come from: only what is new since `seenUpTo`. */
export function newText(item: DeciderItem) {
  return unseenEmails(item)
    .map(e => e.text)
    .join('\n\n');
}

/** The unseen emails before the newest, the context a model reads after the newest one. */
export function earlierNewText(item: DeciderItem) {
  return unseenEmails(item)
    .slice(0, -1)
    .map(e => e.text)
    .join('\n\n');
}

export interface Decided {
  answer: ModelAnswer;
  model: ModelRef;
  by: 'decisions' | 'thinking';
  /** The job the plain facts were sure of; the model only fills in the rest. */
  pinned?: Job;
  sureAt: number;
  /** Pre-extracted structured facts for this conversation, when already computed before the call. */
  extracted?: StructuredExtractResult;
}

/** Unsure mail stays on the visible side (Part 1 item 9): a guessed record or promo is not filed away. */
function sectionOf(job: Job, sure: boolean, person: boolean) {
  if (sure || !HIDDEN_SIDE.has(job)) return JOB_SECTION[job];
  return person ? 'needsYou' : 'updates';
}

interface Shaped {
  treatment: Treatment;
  short: string | null;
  facts: RecordWrite['facts'];
}

const FULL: Shaped = { treatment: 'full', short: null, facts: null };

/** The blocks' treatment once placed (none matching is shown in full); without blocks, the default per job. */
function wantedOf(item: DeciderItem, job: Job, placed: Placement | undefined): MatchedTreatment {
  if (placed) return placed.treatment ?? { shape: 'full' };
  return item.treatment ?? { shape: DEFAULT_SHAPE[job] };
}

/** Shown in full, keeping any fact of a brief that was copied exactly. */
function fullKeeping(
  wanted: MatchedTreatment,
  answer: ModelAnswer,
  source: string,
  backstop: ReadonlyMap<string, string>,
): Shaped {
  if (wanted.shape !== 'brief') return FULL;
  const facts = copiedFacts(wanted.facts ?? [], answer, source, backstop);
  return { ...FULL, facts: facts.length ? facts : null };
}

/** Every fact copied exactly is kept; the brief shows only when each required one is there, else the email is full. */
function briefOf(
  wanted: MatchedTreatment,
  answer: ModelAnswer,
  source: string,
  backstop: ReadonlyMap<string, string>,
): Shaped {
  const facts = copiedFacts(wanted.facts ?? [], answer, source, backstop);
  const copied = new Set(facts.map(f => f.name));
  const required = wanted.required ?? wanted.facts ?? [];
  if (required.every(name => copied.has(name)))
    return { treatment: 'brief', short: answer.short, facts };
  return { ...FULL, facts: facts.length ? facts : null };
}

/** Line or brief only when every guard holds; anything incomplete is shown in full, never hidden (Part 1 item 6). */
function shapeOf(
  item: DeciderItem,
  answer: ModelAnswer,
  sure: boolean,
  mailKind: string | null,
  wanted: MatchedTreatment,
  extracted: StructuredExtractResult,
): Shaped {
  if (!sure) return FULL;
  if (wanted.shape === 'hidden') return { treatment: 'hidden', short: null, facts: null };
  if (wanted.shape === 'full') return FULL;
  const body = newText(item);
  const source = verificationSource(item, body, extracted);
  const backstop = backstopFacts(extracted, mailKind);
  if (fromPerson(item.input) && body.length < SHORT_PERSON_CHARS)
    return fullKeeping(wanted, answer, source, backstop);
  if (!answer.short || !numbersCopied(answer.short, source))
    return fullKeeping(wanted, answer, source, backstop);
  if (wanted.shape === 'line') return { treatment: 'line', short: answer.short, facts: null };
  return briefOf(wanted, answer, source, backstop);
}

const MODEL_WHY = 'The model read it.';

/** The record a model's answer makes, with every check applied. */
export function modelRecord(item: DeciderItem, decided: Decided): RecordWrite {
  const { answer, pinned } = decided;
  const job = pinned ?? answer.job;
  const sure = pinned !== undefined || (answer.sure && answer.confidence >= decided.sureAt);
  const person = fromPerson(item.input);
  const mailKind = person ? null : (item.kindDecision?.mailKind ?? answer.kind);
  const asked = askedTopics(
    answer,
    (item.topics ?? []).map(t => t.topic),
  );
  const topics = asked.length ? asked : null;
  const placed = item.place?.({ job, mailKind, topics });
  const extracted = decided.extracted ?? item.extracted ?? extractItemFacts(item);
  const shaped = shapeOf(item, answer, sure, mailKind, wantedOf(item, job, placed), extracted);
  return {
    kind: 'record',
    accountId: item.accountId,
    remoteThreadId: item.remoteThreadId,
    decidedFrom: item.newest.remoteId,
    job,
    mailKind,
    section: (sure && placed?.section) || sectionOf(job, sure, person),
    ...shaped,
    why: answer.why ?? MODEL_WHY,
    topics,
    confidence: answer.confidence,
    sure,
    decidedBy: decided.by,
    model: decided.model.model,
  };
}
