import type { ModelRef } from '@aplos/contract';
import type { Job } from '../jobs';
import { fromPerson, JOB_SECTION, type RecordWrite, type Treatment } from '../record';
import { askedTopics, exactFacts, numbersCopied, type ModelAnswer } from './answer';
import type { DeciderItem } from './types';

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

/** The emails after `seenUpTo`, oldest first; at least the newest. */
function unseen(item: DeciderItem) {
  const emails = [...(item.earlier ?? []), item.newest];
  const seen = item.seenUpTo ? emails.findIndex(e => e.remoteId === item.seenUpTo) : -1;
  const after = emails.slice(seen + 1);
  return after.length ? after : [item.newest];
}

/** The text the short version and the copied facts must come from: only what is new since `seenUpTo`. */
export function newText(item: DeciderItem) {
  return unseen(item)
    .map(e => e.text)
    .join('\n\n');
}

/** The unseen emails before the newest, the context a model reads after the newest one. */
export function earlierNewText(item: DeciderItem) {
  return unseen(item)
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

/** Line or brief only when every guard holds; anything incomplete is shown in full (Part 1 item 6). */
function shapeOf(item: DeciderItem, answer: ModelAnswer, job: Job, sure: boolean): Shaped {
  const wanted = item.treatment?.shape ?? DEFAULT_SHAPE[job];
  if (!sure) return FULL;
  if (wanted === 'hidden') return { treatment: 'hidden', short: null, facts: null };
  if (wanted === 'full') return FULL;
  const source = newText(item);
  if (fromPerson(item.input) && source.length < SHORT_PERSON_CHARS) return FULL;
  if (!answer.short || !numbersCopied(answer.short, source)) return FULL;
  if (wanted === 'line') return { treatment: 'line', short: answer.short, facts: null };
  const facts = exactFacts(item.treatment?.facts ?? [], answer, source);
  return facts ? { treatment: 'brief', short: answer.short, facts } : FULL;
}

const MODEL_WHY = 'The model read it.';

/** The record a model's answer makes, with every check applied. */
export function modelRecord(item: DeciderItem, decided: Decided): RecordWrite {
  const { answer, pinned } = decided;
  const job = pinned ?? answer.job;
  const sure = pinned !== undefined || (answer.sure && answer.confidence >= decided.sureAt);
  const person = fromPerson(item.input);
  const shaped = shapeOf(item, answer, job, sure);
  const topics = askedTopics(
    answer,
    (item.topics ?? []).map(t => t.topic),
  );
  return {
    kind: 'record',
    accountId: item.accountId,
    remoteThreadId: item.remoteThreadId,
    decidedFrom: item.newest.remoteId,
    job,
    mailKind: person ? null : answer.kind,
    section: sectionOf(job, sure, person),
    ...shaped,
    why: answer.why ?? MODEL_WHY,
    topics: topics.length ? topics : null,
    confidence: answer.confidence,
    sure,
    decidedBy: decided.by,
    model: decided.model.model,
  };
}
