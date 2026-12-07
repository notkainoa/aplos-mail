import type { Job } from '../jobs';
import { fromPerson, type RecordWrite, type Treatment } from '../record';
import type { DeciderItem, KindDecision, MatchedTreatment, Placement } from './types';

/**
 * Machine mail is decided per kind (RETHINK.md Part 1 item 4): one shop's shipping notices look the same every time,
 * so the next one takes the kind's last sure decision instead of a model call. A kind shown in full or hidden needs
 * no call at all; a line or a brief still needs its own short version, so it asks once with the job given and never
 * goes on to the thinking model. Mail from people is always decided per email.
 */

/** Why a conversation was decided like the last one of its kind. */
export const KIND_WHY = 'Decided like the last email of this kind.';
/** Why it follows the owner's correction to its kind. */
export const KIND_YOU_WHY = 'You moved one of this kind here.';

/** A subject with its changing parts taken out: "Your order 1002 has shipped" and "…1003…" share one shape. */
export function subjectShape(subject: string): string {
  return subject
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\s*((re|fwd?|aw|wg)\s*:\s*)+/, '')
    .replace(/[0-9]+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

export type KindPlan =
  { readonly record: RecordWrite } | { readonly item: DeciderItem; readonly pinned: Job };

const NO_CALL: readonly Treatment[] = ['full', 'hidden'];

/** The owner's correction stands as made; a model's decision is placed again with today's blocks. */
function placeOf(item: DeciderItem, kd: KindDecision): Placement {
  const asMade = { section: kd.section, treatment: { shape: kd.treatment, facts: kd.facts } };
  if (kd.decidedBy === 'you' || !item.place) return asMade;
  const placed = item.place({ job: kd.job, mailKind: kd.mailKind, topics: kd.topics });
  return {
    section: placed.section || kd.section,
    treatment: placed.treatment ?? { shape: 'full' },
  };
}

function reusedRecord(item: DeciderItem, kd: KindDecision, section: string, treatment: Treatment) {
  const record: RecordWrite = {
    kind: 'record',
    accountId: item.accountId,
    remoteThreadId: item.remoteThreadId,
    decidedFrom: item.newest.remoteId,
    seenUpTo: item.seenUpTo,
    job: kd.job,
    mailKind: kd.mailKind,
    section,
    treatment,
    short: null,
    facts: null,
    topics: kd.topics,
    confidence: null,
    sure: true,
    ...reusedBy(kd),
  };
  return record;
}

/**
 * A copy of your correction is not itself a correction: it is decided here, by the plain facts, so a newer email in
 * that conversation is decided again. The correction stays the kind's word (`lastOfKind` looks for it first).
 */
function reusedBy(kd: KindDecision): Pick<RecordWrite, 'decidedBy' | 'model' | 'why'> {
  if (kd.decidedBy === 'you') return { decidedBy: 'facts', model: null, why: KIND_YOU_WHY };
  return { decidedBy: kd.decidedBy, model: kd.model, why: KIND_WHY };
}

/** Whether a plain-facts write is the kind's decision rather than the facts' own fallback. */
export function fromKind(w: RecordWrite): boolean {
  return w.why === KIND_YOU_WHY || w.why === KIND_WHY;
}

/** How the kind's last sure decision decides `item`; none for mail from people or a kind never decided. */
export function kindPlan(item: DeciderItem): KindPlan | undefined {
  const kd = item.kindDecision;
  if (!kd || fromPerson(item.input)) return undefined;
  const placed = placeOf(item, kd);
  const section = placed.section ?? kd.section;
  const wanted: MatchedTreatment = placed.treatment ?? { shape: 'full' };
  if (NO_CALL.includes(wanted.shape))
    return { record: reusedRecord(item, kd, section, wanted.shape) };
  const fixed: Placement = { section, treatment: wanted };
  return { pinned: kd.job, item: { ...item, treatment: wanted, place: () => fixed } };
}
