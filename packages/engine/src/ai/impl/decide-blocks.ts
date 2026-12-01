import {
  compileBlocks,
  sectionFor,
  treatmentFor,
  type CompiledBlocks,
  type ConversationFacts,
  type Loaded,
  type LoadedBlocks,
} from '../../blocks/resolve';
import type { CompiledTreatment } from '../../blocks/resolve/compile';
import type { HomeOrder, Match, SectionBlock, TreatmentBlock } from '../../blocks/types';
import home from '../../blocks/defaults/home.json' with { type: 'json' };
import everythingElseSection from '../../blocks/defaults/sections/everythingElse.json' with { type: 'json' };
import needsYouSection from '../../blocks/defaults/sections/needsYou.json' with { type: 'json' };
import newPeopleSection from '../../blocks/defaults/sections/newPeople.json' with { type: 'json' };
import newslettersSection from '../../blocks/defaults/sections/newsletters.json' with { type: 'json' };
import recordsSection from '../../blocks/defaults/sections/records.json' with { type: 'json' };
import updatesSection from '../../blocks/defaults/sections/updates.json' with { type: 'json' };
import waitingOnSection from '../../blocks/defaults/sections/waitingOn.json' with { type: 'json' };
import bills from '../../blocks/defaults/treatments/bills.json' with { type: 'json' };
import everythingElse from '../../blocks/defaults/treatments/everythingElse.json' with { type: 'json' };
import needsYou from '../../blocks/defaults/treatments/needsYou.json' with { type: 'json' };
import newPeople from '../../blocks/defaults/treatments/newPeople.json' with { type: 'json' };
import newsletters from '../../blocks/defaults/treatments/newsletters.json' with { type: 'json' };
import records from '../../blocks/defaults/treatments/records.json' with { type: 'json' };
import shipping from '../../blocks/defaults/treatments/shipping.json' with { type: 'json' };
import signInCodes from '../../blocks/defaults/treatments/signInCodes.json' with { type: 'json' };
import travel from '../../blocks/defaults/treatments/travel.json' with { type: 'json' };
import updates from '../../blocks/defaults/treatments/updates.json' with { type: 'json' };
import type { EngineServices } from '../../runtime/services';
import type { StoreReader } from '../../store/port';
import type { DeciderItem, MatchedTreatment, TopicSection } from '../decider/types';
import type { Job } from '../jobs';

/**
 * The blocks the decider places new mail with (RETHINK.md Part 3 items 12, 16 and 24): the live compiled set from a
 * port, or our shipped defaults until the block loader feeds one. The blocks give each conversation its topics to
 * check, the facts to copy and, once the model has answered, its section and treatment.
 */

/** The compiled set plus the kinds its matches name, so the model can use one (compiled matches do not list them). */
export interface DecideBlocks {
  compiled: CompiledBlocks;
  kinds: readonly string[];
}

const ours = <B>(entries: Record<string, unknown>): Loaded<B>[] =>
  Object.entries(entries).map(([name, block]) => ({ name, origin: 'ours', block: block as B }));

/** Our defaults as `blocks/defaults/` ships them (a test checks the two agree). */
export const SHIPPED_BLOCKS: LoadedBlocks = {
  home: home as HomeOrder,
  sections: ours<SectionBlock>({
    everythingElse: everythingElseSection,
    needsYou: needsYouSection,
    newPeople: newPeopleSection,
    newsletters: newslettersSection,
    records: recordsSection,
    updates: updatesSection,
    waitingOn: waitingOnSection,
  }),
  treatments: ours<TreatmentBlock>({
    bills,
    everythingElse,
    needsYou,
    newPeople,
    newsletters,
    records,
    shipping,
    signInCodes,
    travel,
    updates,
  }),
  rules: [],
};

const kindsOf = (match: Match) =>
  match.kind === undefined ? [] : Array.isArray(match.kind) ? match.kind : [match.kind];

/** What the block loader hands over after it compiles a change of block files. */
export function blocksView(loaded: LoadedBlocks): DecideBlocks {
  const all = [...loaded.sections, ...loaded.treatments, ...loaded.rules];
  const kinds = [...new Set(all.flatMap(b => kindsOf(b.block.match) as string[]))].sort();
  return { compiled: compileBlocks(loaded), kinds };
}

let shipped: DecideBlocks | undefined;
const shippedBlocks = () => (shipped ??= blocksView(SHIPPED_BLOCKS));

const sources = new WeakMap<EngineServices, () => DecideBlocks>();

/** The port the block loader fills with the live set; until it does, our shipped defaults place the mail. */
export function useDecideBlocks(services: EngineServices, source: () => DecideBlocks) {
  sources.set(services, source);
}

export function decideBlocks(services: EngineServices): DecideBlocks {
  return sources.get(services)?.() ?? shippedBlocks();
}

/** Every topic a section, treatment or rule names, once each (Part 3 item 12). */
function topicsOf(compiled: CompiledBlocks): TopicSection[] {
  const out = new Map<string, TopicSection>();
  for (const b of [...compiled.sections, ...compiled.treatments, ...compiled.rules]) {
    const topic = b.match.topic;
    if (topic !== undefined && !out.has(topic)) out.set(topic, { name: b.name, topic });
  }
  return [...out.values()];
}

const JOBS: readonly Job[] = ['ask', 'update', 'read', 'newPerson', 'record', 'other'];

/** What the plain facts already know: the job they are sure of, and whether a person wrote it (no kind then). */
export interface Known {
  pinned?: Job;
  person: boolean;
}

/** Treatments whose fixed fields could hold for some job and kind the model may give (topics are not known yet). */
function candidates(blocks: DecideBlocks, facts: ConversationFacts, known: Known, now: number) {
  const jobs = known.pinned ? [known.pinned] : JOBS;
  const kinds = known.person ? [null] : [null, ...blocks.kinds];
  const could = (t: CompiledTreatment) =>
    jobs.some(job =>
      kinds.some(mailKind => t.match.fixed({ record: { job, mailKind }, facts }, now)),
    );
  return blocks.compiled.treatments.filter(could);
}

/** What to ask the model for: the facts of every brief that could match, or the shortest shape that could. */
function askedOf(found: readonly CompiledTreatment[]): MatchedTreatment {
  const facts = [...new Set(found.flatMap(t => t.facts ?? []))];
  if (facts.length) return { shape: 'brief', facts };
  if (found.some(t => t.shape === 'line')) return { shape: 'line' };
  return { shape: found[0]?.shape ?? 'full' };
}

/** The blocks' part of one decider item. */
export function blocksPart(
  blocks: DecideBlocks,
  facts: ConversationFacts,
  known: Known,
  now: number,
): Pick<DeciderItem, 'topics' | 'treatment' | 'place' | 'kinds'> {
  const { compiled } = blocks;
  const found = candidates(blocks, facts, known, now);
  return {
    topics: topicsOf(compiled),
    treatment: askedOf(found),
    kinds: blocks.kinds,
    place: decided => {
      const c = { record: decided, facts };
      const options = { ai: true, now };
      const t = treatmentFor(compiled, c, options);
      return {
        section: sectionFor(compiled, c, options)?.name ?? null,
        treatment: t ? { shape: t.shape, facts: t.facts } : null,
      };
    },
  };
}

interface FactsRow {
  [k: string]: string | number | null;
  sender: string | null;
  date: number | null;
  account: string;
  sent_to: number | null;
  reply_status: string | null;
  labels: string | null;
}

const LABEL_SEP = '\u001f';

/** The fixed fields the blocks match on (Part 3 item 12), from the email the record is decided from. */
export function conversationFacts(
  q: StoreReader,
  threadId: number,
  decidedFrom: string,
): ConversationFacts {
  const r = q.get<FactsRow>(
    `SELECT m.from_addr AS sender, m.date, a.address AS account, c.sent_to, w.reply_status,
      (SELECT group_concat(f.name, char(31)) FROM message_folders mf JOIN folders f ON f.id = mf.folder_id
        WHERE mf.message_id = m.id) AS labels
    FROM threads t JOIN accounts a ON a.id = t.account_id
    LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = ?
    LEFT JOIN correspondents c ON c.account_id = t.account_id AND c.address = lower(trim(m.from_addr))
    LEFT JOIN thread_workflow w ON w.thread_id = t.id
    WHERE t.id = ?`,
    decidedFrom,
    threadId,
  );
  return {
    sender: r?.sender ?? '',
    account: r?.account ?? '',
    labels: r?.labels ? r.labels.split(LABEL_SEP) : [],
    date: r?.date ?? 0,
    writtenTo: (r?.sent_to ?? 0) > 0,
    awaitingReply: r?.reply_status === 'awaitingReply',
  };
}
