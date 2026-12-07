import {
  sectionFor,
  treatmentFor,
  type CompiledBlocks,
  type TreatmentChoice,
} from '../../blocks/resolve';
import { parseStored, withDefaults } from '../../runtime/settings';
import type { CommitExtensionTx } from '../../store/port';
import { PERSON_WHY, type FactsPlacement, type RecordWrite, type Treatment } from '../record';
import { conversationFacts } from './decide-blocks';

/*
 * Where a record goes by the blocks' fixed fields, with no model (RETHINK.md Part 3 items 12 and 33): the plain facts'
 * record as it is written, and every record again when a block file changes.
 */

/** Only a sure record is hidden; our blocks never hide what a person wrote, as the plain facts never do (Part 1 item 11). */
function mayHide(w: RecordWrite, choice: TreatmentChoice | null) {
  if (!w.sure) return false;
  return !(w.decidedBy === 'facts' && w.why === PERSON_WHY && choice?.origin === 'ours');
}

/** A line or brief needs its short version; without one the email is shown in full (Part 1 item 6). */
export function fixedShape(w: RecordWrite, choice: TreatmentChoice | null): Treatment {
  const shape = choice?.shape ?? 'full';
  if ((shape === 'line' || shape === 'brief') && !w.short) return 'full';
  if (shape === 'hidden' && !mayHide(w, choice)) return 'full';
  return shape;
}

/** Background AI on: a topic block then waits for the model, off it falls back to its fixed fields. */
function backgroundOn(tx: CommitExtensionTx) {
  const data = tx.get<{ data: string }>('SELECT data FROM settings WHERE id = 1')?.data;
  return withDefaults(parseStored(data)).ai.background;
}

/** The plain facts' record placed by `compiled`, inside the commit that writes it. */
export function factsPlacement(compiled: CompiledBlocks): FactsPlacement {
  return (w, tx) => {
    const threadId = tx.threadRowId(w.accountId, w.remoteThreadId);
    if (threadId === undefined) return w;
    const { job, mailKind, topics, section, treatment, facts, decidedBy } = w;
    const record = { job, mailKind, topics, section, treatment, facts, decidedBy };
    const c = { record, facts: conversationFacts(tx, threadId, w.decidedFrom) };
    const options = { ai: backgroundOn(tx), now: tx.now() };
    const placed = sectionFor(compiled, c, options)?.name ?? w.section;
    return { ...w, section: placed, treatment: fixedShape(w, treatmentFor(compiled, c, options)) };
  };
}
