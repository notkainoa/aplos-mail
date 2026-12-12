import {
  rematchFixed,
  sectionFor,
  treatmentFor,
  type CompiledBlocks,
  type ConversationFacts,
  type RematchChange,
  type TreatmentChoice,
} from '../../blocks/resolve';
import { decideMany } from '../decider';
import { capOpen } from '../decider/budget';
import type {
  DeciderConfig,
  DeciderDeps,
  DeciderItem,
  MatchedTreatment,
  TopicSection,
} from '../decider';
import type { MetaWrite, StorePort } from '../../store/port';
import type { DecidedBy, RecordWrite, Treatment } from '../record';
import { fixedShape } from './place-fixed';
import { readRecords, type StoredRecord } from './redo-read';
import { nextDayStart, readSaved, savedWrites, type SavedRedo } from './redo-saved';

/*
 * The two-speed redo (RETHINK.md Part 3 item 33). When block files change, the fast speed matches every record again
 * on its fixed fields with no model and writes the moves at once; the slow speed sends the last two weeks' topic and
 * brief checks through the decider, in batches, while the daily cap is open (Part 4 item 4). Corrections never move.
 */

/** Only this many days of mail are worth a model call when a block changes. */
export const SLOW_DAYS = 14;
const DAY_MS = 86_400_000;
const WRITES_PER_COMMIT = 500;

/** The decider's input for one conversation (its emails' text), read by the wiring. */
export interface SlowSource {
  /** False once newer blocks took over: this redo then asks and writes nothing more. Absent: always current. */
  current?(): boolean;
  item(
    accountId: string,
    remoteThreadId: string,
  ): Omit<DeciderItem, 'topics' | 'treatment' | 'current'> | undefined;
}

export interface SlowDeps {
  config: DeciderConfig;
  decider: DeciderDeps;
  source: SlowSource;
}

export interface RedoDeps {
  store: StorePort;
  now: () => number;
  /** Absent, or the decider turned off: AI is off and nothing is queued. */
  slow?: SlowDeps;
  /** The block set's content key: with it, the slow work left is kept in the store (B6e). Absent: memory only. */
  blocks?: string;
  /** The saved work is due at a new time; called after the commit. */
  onSaved?: () => void;
}

/** One conversation waiting for the slow speed. */
export interface Queued {
  /** The record's id (its thread row), as saved. */
  id: string;
  accountId: string;
  remoteThreadId: string;
  topics: readonly TopicSection[];
  treatment?: MatchedTreatment;
  decidedBy: DecidedBy;
  /** The topic matches the record already holds; the model is asked only about the others. */
  checked: RecordWrite['topics'];
  facts: ConversationFacts;
  /** The short version, facts, and action the record already holds, kept when the model is not asked for them again. */
  held: Pick<RecordWrite, 'decidedFrom' | 'short' | 'facts' | 'action'>;
}

export interface RedoReport {
  /** Records the fast speed moved. */
  moved: number;
  /** Records the slow speed wrote. */
  decided: number;
  /** Conversations still queued, such as when the cap closed. */
  left: number;
}

/** The trigger the block loader calls after it compiles a change of block files. */
export interface BlocksChanged {
  onBlocksChanged(compiled: CompiledBlocks): Promise<RedoReport>;
  /**
   * Drains what the cap left, such as on the next day: with `compiled`, the work saved in the store for those blocks
   * (after a restart too); without, what this redo holds in memory.
   */
  resume(compiled?: CompiledBlocks): Promise<RedoReport>;
}

function moveOf(s: StoredRecord, change: RematchChange): RecordWrite {
  return {
    ...s.write,
    section: change.section?.name ?? s.write.section,
    treatment: fixedShape(s.write, change.treatment),
  };
}

const unchanged = (a: RecordWrite, b: RecordWrite) =>
  a.section === b.section && a.treatment === b.treatment;

/** Each pass gets fresh commit ids, so moving mail back after a change is never a replay; unchanged records are skipped instead. */
function commitAll(store: StorePort, writes: readonly (RecordWrite | MetaWrite)[]) {
  if (writes.length === 0) return;
  const pass = globalThis.crypto.randomUUID();
  for (let i = 0; i < writes.length; i += WRITES_PER_COMMIT) {
    const batch = writes.slice(i, i + WRITES_PER_COMMIT);
    store.commit({ opId: `blocks-redo:${pass}:${i}`, origin: 'system', writes: batch });
  }
}

function askedFor(choice: TreatmentChoice | null): MatchedTreatment | undefined {
  return choice ? { shape: choice.shape, facts: choice.facts } : undefined;
}

function topicSections(compiled: CompiledBlocks, topics: readonly string[]): TopicSection[] {
  const wanted = new Set(topics);
  const blocks = [...compiled.sections, ...compiled.treatments, ...compiled.rules];
  const out = new Map<string, TopicSection>();
  for (const b of blocks) {
    const topic = b.match.topic;
    if (topic !== undefined && wanted.has(topic) && !out.has(topic))
      out.set(topic, { name: b.name, topic });
  }
  return [...out.values()];
}

const shortens = (c: TreatmentChoice | null | undefined) =>
  c?.shape === 'line' || c?.shape === 'brief';

function queuedOf(
  compiled: CompiledBlocks,
  s: StoredRecord,
  topics: readonly string[],
  now: number,
  shortFor?: TreatmentChoice | null,
) {
  // Ask for the shape the blocks give if the topics asked about match; if they don't, the record keeps what it held.
  const asked = topics.map(topic => ({ topic, sure: true }));
  const record = { ...s.conversation.record, topics: [...(s.write.topics ?? []), ...asked] };
  const options = { ai: true, now };
  const hoped = treatmentFor(compiled, { ...s.conversation, record }, options);
  // The fixed fields' line or brief still needs its short version should the topics not match.
  const ask = shortens(shortFor) && !shortens(hoped) ? (shortFor ?? null) : hoped;
  return {
    id: s.id,
    accountId: s.write.accountId,
    remoteThreadId: s.write.remoteThreadId,
    topics: topicSections(compiled, topics),
    treatment: askedFor(ask),
    decidedBy: s.write.decidedBy,
    checked: s.write.topics,
    facts: s.conversation.facts,
    held: {
      decidedFrom: s.write.decidedFrom,
      short: s.write.short ?? null,
      facts: s.write.facts ?? null,
      action: s.write.action ?? null,
    },
  };
}

interface Fast {
  moved: number;
  queue: Queued[];
  since: number;
}

/** The slow speed looks only at the last two weeks, and never at a correction. */
function slowQueue(
  compiled: CompiledBlocks,
  byId: ReadonlyMap<string, StoredRecord>,
  wanted: readonly { id: string; topics: readonly string[] }[],
  shortFor: ReadonlyMap<string, TreatmentChoice | null>,
  now: number,
  since: number,
) {
  const queue: Queued[] = [];
  for (const { id, topics } of wanted) {
    const s = byId.get(id);
    if (!s || s.write.decidedBy === 'you' || s.conversation.facts.date < since) continue;
    queue.push(queuedOf(compiled, s, topics, now, shortFor.get(id)));
  }
  return queue;
}

/** With `only`, just the saved conversations, in the window they were queued in. */
function fastPass(deps: RedoDeps, compiled: CompiledBlocks, ai: boolean, only?: SavedRedo): Fast {
  const now = deps.now();
  const since = only?.since ?? now - SLOW_DAYS * DAY_MS;
  const ids = only && new Set(only.left);
  const stored = deps.store.read(readRecords).filter(s => !ids || ids.has(s.id));
  const byId = new Map(stored.map(s => [s.id, s]));
  const items = stored.map(s => ({ id: s.id, conversation: s.conversation }));
  const { changes, slow } = rematchFixed(compiled, items, { ai, now });
  const writes: RecordWrite[] = [];
  const shortFor = new Map<string, TreatmentChoice | null>();
  for (const change of changes) {
    const s = byId.get(change.id);
    if (!s) continue;
    const next = moveOf(s, change);
    if (ai && next.treatment !== (change.treatment?.shape ?? 'full'))
      shortFor.set(s.id, change.treatment);
    if (!unchanged(next, s.write)) writes.push(next);
  }
  commitAll(deps.store, writes);
  // One ask per conversation: one already asked about its topics gets its short version from the same answer.
  const asked = new Set(slow.map(item => item.id));
  const shortless = [...shortFor.keys()]
    .filter(id => !asked.has(id))
    .map(id => ({ id, topics: [] }));
  const wanted = [...slow, ...shortless];
  const queue = ai ? slowQueue(compiled, byId, wanted, shortFor, now, since) : [];
  return { moved: writes.length, queue, since };
}

function itemOf(q: Queued, source: SlowSource): DeciderItem[] {
  const base = source.item(q.accountId, q.remoteThreadId);
  if (!base) return [];
  return [
    { ...base, topics: q.topics, treatment: q.treatment, current: { decidedBy: q.decidedBy } },
  ];
}

/** The model answers only the topics it was asked; the matches the record held stay. */
function mergedTopics(checked: RecordWrite['topics'], answered: RecordWrite['topics']) {
  const byTopic = new Map((checked ?? []).map(t => [t.topic, t]));
  for (const t of answered ?? []) byTopic.set(t.topic, t);
  return byTopic.size > 0 ? [...byTopic.values()] : null;
}

/** A line needs its short version and a brief its facts; without them the email is shown in full. */
function shownAs(w: RecordWrite, choice: TreatmentChoice | null): Treatment {
  const shape = choice?.shape ?? 'full';
  if ((shape === 'line' || shape === 'brief') && !w.short) return 'full';
  const held = new Set((w.facts ?? []).map(f => f.name.toLowerCase()));
  const wanted = shape === 'brief' ? (choice?.facts ?? []) : [];
  return wanted.every(f => held.has(f.toLowerCase())) ? shape : 'full';
}

/** A model's record goes to the section and shape the blocks give it, now that its topics are checked. */
/** A sure answer the model gave no short version or facts for keeps the ones the record held for the same email. */
function withHeld(q: Queued, w: RecordWrite): RecordWrite {
  if (!w.sure || w.decidedFrom !== q.held.decidedFrom) return w;
  const action = w.action ?? q.held.action;
  return {
    ...w,
    short: w.short ?? q.held.short,
    facts: mergedFacts(q.held.facts, w.facts),
    ...(action ? { action } : {}),
  };
}

/** The new facts win by name; the held ones the model was not asked for again stay. */
function mergedFacts(held: RecordWrite['facts'], fresh: RecordWrite['facts']) {
  if (!held?.length) return fresh ?? null;
  const names = new Set((fresh ?? []).map(f => f.name.toLowerCase()));
  return [...held.filter(f => !names.has(f.name.toLowerCase())), ...(fresh ?? [])];
}

function placed(
  compiled: CompiledBlocks,
  q: Queued,
  answer: RecordWrite,
  now: number,
): RecordWrite {
  const w = withHeld(q, answer);
  const topics = mergedTopics(q.checked, w.topics);
  const { job, mailKind, section, treatment, decidedBy } = w;
  const record = { job, mailKind, topics, section, treatment, facts: w.facts, decidedBy };
  const conversation = { record, facts: q.facts };
  const options = { ai: true, now };
  const choice = sectionFor(compiled, conversation, options);
  // An unsure model keeps the email in full; no block hides or shortens it.
  const shape = w.sure ? shownAs(w, treatmentFor(compiled, conversation, options)) : w.treatment;
  return { ...w, topics, section: choice?.name ?? w.section, treatment: shape };
}

/** The saved work as it stands: what is still queued. Each batch's commit carries it, so nothing is asked twice. */
function saveWrites(deps: RedoDeps, state: State, at?: number): MetaWrite[] {
  if (deps.blocks === undefined) return [];
  const left = state.queue.map(q => q.id);
  return savedWrites({ blocks: deps.blocks, since: state.since, left }, at);
}

async function drainOnce(
  deps: RedoDeps,
  slow: SlowDeps,
  state: State,
  compiled: CompiledBlocks,
  batch: Queued[],
) {
  const items = batch.flatMap(q => itemOf(q, slow.source));
  const results = await decideMany(items, slow.config, slow.decider);
  if (slow.source.current?.() === false) return 0;
  const writes: RecordWrite[] = [];
  const capped = !capOpen(slow.config.dailyCap, slow.decider.usage, slow.decider.now());
  const unasked: Queued[] = [];
  results.forEach((w, i) => {
    const q = batch.find(
      b => b.remoteThreadId === items[i].remoteThreadId && b.accountId === items[i].accountId,
    );
    if (!w || !q) return;
    // The plain facts already had their say in the fast speed; a failed call writes nothing, and one the cap
    // refused (such as when new mail spent it meanwhile) stays queued for the next day.
    if (w.decidedBy === 'facts') {
      if (capped) unasked.push(q);
      return;
    }
    writes.push(placed(compiled, q, w, deps.now()));
  });
  state.queue.unshift(...unasked);
  commitAll(deps.store, [...writes, ...saveWrites(deps, state)]);
  return writes.length;
}

/** The slow speed: one decider batch at a time while the daily cap is open. */
async function drain(deps: RedoDeps, state: State) {
  const slow = deps.slow;
  let decided = 0;
  if (!slow || !state.compiled) return decided;
  const { config, decider } = slow;
  const current = () => slow.source.current?.() !== false;
  while (
    state.queue.length > 0 &&
    current() &&
    capOpen(config.dailyCap, decider.usage, decider.now())
  ) {
    const batch = state.queue.splice(0, Math.max(1, config.batchSize));
    decided += await drainOnce(deps, slow, state, state.compiled, batch);
  }
  // The cap closed: the work left is due again on its next day.
  if (state.queue.length > 0 && current() && deps.blocks !== undefined) {
    commitAll(deps.store, saveWrites(deps, state, nextDayStart(decider.now())));
    deps.onSaved?.();
  }
  return decided;
}

interface State {
  compiled?: CompiledBlocks;
  queue: Queued[];
  since: number;
}

export function blocksRedo(deps: RedoDeps): BlocksChanged {
  const state: State = { queue: [], since: 0 };
  const ai = () => Boolean(deps.slow?.config.enabled);
  const report = async (moved: number): Promise<RedoReport> => {
    const decided = await drain(deps, state);
    return { moved, decided, left: state.queue.length };
  };
  const start = (compiled: CompiledBlocks, fast: Fast) => {
    state.compiled = compiled;
    state.queue = fast.queue;
    state.since = fast.since;
    // A newer change replaces the saved work; a resume clears its due time until the cap stops it again.
    commitAll(deps.store, saveWrites(deps, state));
    return report(fast.moved);
  };
  const resumeSaved = (compiled: CompiledBlocks): Promise<RedoReport> => {
    const saved = deps.store.read(readSaved);
    if (deps.blocks === undefined) return report(0);
    if (!saved || saved.blocks !== deps.blocks) {
      commitAll(deps.store, savedWrites(undefined));
      return Promise.resolve({ moved: 0, decided: 0, left: 0 });
    }
    // No model can answer now: the work waits for the next day rather than being dropped.
    if (!ai()) {
      commitAll(deps.store, savedWrites(saved, nextDayStart(deps.now())));
      deps.onSaved?.();
      return Promise.resolve({ moved: 0, decided: 0, left: saved.left.length });
    }
    return start(compiled, fastPass(deps, compiled, true, saved));
  };
  return {
    onBlocksChanged: compiled => start(compiled, fastPass(deps, compiled, ai())),
    resume: compiled => (compiled ? resumeSaved(compiled) : report(0)),
  };
}
