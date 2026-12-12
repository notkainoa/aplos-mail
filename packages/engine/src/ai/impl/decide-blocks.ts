import { loadedBlocks } from '../../blocks/live/compiled';
import { bundledDefaults } from '../../blocks/live/defaults';
import {
  BlockFilesError,
  openBlockLoader,
  type BlockFiles,
  type BlockSet,
} from '../../blocks/loader';
import type { BlocksHub } from '../../blocks/module';
import {
  compileBlocks,
  sectionFor,
  treatmentFor,
  type CompiledBlocks,
  type ConversationFacts,
  type LoadedBlocks,
} from '../../blocks/resolve';
import type { CompiledTreatment } from '../../blocks/resolve/compile';
import type { Match } from '../../blocks/types';
import type { EngineServices } from '../../runtime/services';
import type { StoreReader } from '../../store/port';
import type { DeciderItem, MatchedTreatment, TopicSection } from '../decider/types';
import type { Job } from '../jobs';

/**
 * The blocks the decider places new mail with (RETHINK.md Part 3 items 12, 16 and 24): the running block loader's
 * set, or, with no block folder, a loader over our bundled defaults alone. The blocks give each conversation its
 * topics to check, the facts to copy and, once the model has answered, its section and treatment.
 */

/** The compiled set plus the kinds its matches name, so the model can use one (compiled matches do not list them). */
export interface DecideBlocks {
  compiled: CompiledBlocks;
  kinds: readonly string[];
}

const kindsOf = (match: Match) =>
  match.kind === undefined ? [] : Array.isArray(match.kind) ? match.kind : [match.kind];

/** The decider's view of a loaded set. */
export function blocksView(loaded: LoadedBlocks): DecideBlocks {
  const all = [...loaded.sections, ...loaded.treatments, ...loaded.rules];
  const kinds = [...new Set(all.flatMap(b => kindsOf(b.block.match) as string[]))].sort();
  return { compiled: compileBlocks(loaded), kinds };
}

const refuse = () => Promise.reject(new BlockFilesError('readOnly'));

/** A data folder with nothing in it, for a host that gave no block folder. */
const NO_FILES: BlockFiles = {
  list: async () => [],
  read: async () => undefined,
  write: refuse,
  remove: refuse,
  watch: () => () => undefined,
};

let oursOnly: Promise<BlockSet> | undefined;

function defaultsOnly() {
  oursOnly ??= openBlockLoader({
    user: NO_FILES,
    defaults: bundledDefaults(),
    clock: { now: () => 0 },
  }).then(loader => loader.current());
  return oursOnly;
}

const views = new WeakMap<BlockSet, DecideBlocks>();

function viewOf(set: BlockSet) {
  let view = views.get(set);
  if (!view) views.set(set, (view = blocksView(loadedBlocks(set))));
  return view;
}

/** The live set from the running loader (`services.blocks`); our bundled defaults when there is none. */
export async function currentSet(services: EngineServices & { blocks?: BlocksHub }) {
  const service = await services.blocks?.open().catch(() => undefined);
  return service ? service.loader.current() : defaultsOnly();
}

export async function decideBlocks(services: EngineServices & { blocks?: BlocksHub }) {
  return viewOf(await currentSet(services));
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
  in_inbox: number;
  last_live_from_me: number | null;
  last_inbound_date: number | null;
  labels: string | null;
}

const LABEL_SEP = '\u001f';

/** The fixed fields the blocks match on (Part 3 item 12), from the email the record is decided from. */
export function conversationFacts(
  q: Pick<StoreReader, 'get'>,
  threadId: number,
  decidedFrom: string,
): ConversationFacts {
  const r = q.get<FactsRow>(
    `SELECT m.from_addr AS sender, m.date, a.address AS account, c.sent_to, w.reply_status,
      EXISTS (SELECT 1 FROM thread_folders tf JOIN folders f ON f.id = tf.folder_id
        WHERE tf.thread_id = t.id AND f.role = 'inbox') AS in_inbox,
      (SELECT (lm.flags & 16) <> 0 FROM messages lm
        WHERE lm.thread_id = t.id AND (lm.flags & 8) = 0
          AND NOT EXISTS (SELECT 1 FROM message_folders lmf JOIN folders lf ON lf.id = lmf.folder_id
            WHERE lmf.message_id = lm.id AND lf.role IN ('trash', 'spam'))
        ORDER BY lm.internal_date DESC, lm.id DESC LIMIT 1) AS last_live_from_me,
      t.last_inbound_date,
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
  const autoAwaiting =
    r !== undefined &&
    r.reply_status === null &&
    r.in_inbox === 1 &&
    r.last_inbound_date !== null &&
    r.last_live_from_me === 1;
  return {
    sender: r?.sender ?? '',
    account: r?.account ?? '',
    labels: r?.labels ? r.labels.split(LABEL_SEP) : [],
    date: r?.date ?? 0,
    writtenTo: (r?.sent_to ?? 0) > 0,
    awaitingReply: r?.reply_status === 'awaitingReply' || autoAwaiting,
  };
}
