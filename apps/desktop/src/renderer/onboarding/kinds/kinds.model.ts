/**
 * The kinds review during the first sync (RETHINK Part 2, owner 2026-11-29). From your newest two weeks it finds your
 * highest-volume kinds of mail and shows them one at a time, five a round, each with a real example and our default
 * already picked ("Updates, as a brief"). Return keeps it, Change picks the next treatment, More keeps going. Then one
 * question: show promos or keep them hidden. Esc skips the rest: the defaults apply and promos stay hidden.
 * Records come through the panel protocol (`readSection`), never the email's text.
 */
import { PANEL_PROTOCOL_VERSION, type PanelRecord } from '@aplos/contract/panels/protocol';
import { senderOf, type PanelHost } from '../firstLook/firstLook.model';
import { PROMO_KIND, type BlockMatch, type Shape } from './blocks';

const DAY = 86_400_000;
/** The review looks at the newest two weeks, which the first sync sorts first. */
export const REVIEW_WINDOW_MS = 14 * DAY;
export const KINDS_PER_ROUND = 5;
/** The sections machine mail lands in (RETHINK Part 2); people's mail has no kind. */
export const KIND_SECTIONS = ['updates', 'newsletters', 'receipts', 'everythingElse'] as const;
export const KIND_READ_LIMIT = 500;

const SHAPES: readonly Shape[] = ['line', 'brief', 'full', 'hidden'];

const SHAPE_WORDS: Readonly<Record<Shape, string>> = {
  line: 'as one line',
  brief: 'as a brief',
  full: 'in full',
  hidden: 'not shown',
};

const JOB_LABELS: Readonly<Record<string, string>> = {
  update: 'Updates',
  read: 'Newsletters',
  record: 'Receipts and records',
  other: 'Everything else',
};

export const KINDS_COPY = {
  title: 'How Aplos shows your mail',
  lede: 'Your most common mail from the last two weeks, one kind at a time. Keep our pick or change it.',
  keep: 'Keep',
  change: 'Change',
  more: 'More kinds',
  promosQuestion: 'Show promos?',
  promosLede:
    'Promos are sales and offers. Show them in their own section, or keep them hidden in Everything else.',
  promosShow: 'Show promos',
  promosHide: 'Keep them hidden',
  failed: 'Could not save that choice',
  failedDetail: 'Nothing changed in your mail. Try again, or press Esc to keep our picks.',
  retry: 'Try again',
} as const;

export interface KindExample {
  readonly sender: string;
  readonly subject: string;
  readonly why: string;
  readonly date: number;
  readonly unread: boolean;
}

export interface ReviewKind {
  readonly id: string;
  readonly match: BlockMatch;
  readonly label: string;
  readonly count: number;
  /** Our default: the treatment most of this kind already has. */
  readonly shape: Shape;
  /** What Change steps through; a brief needs facts to copy. */
  readonly shapes: readonly Shape[];
  readonly facts: readonly string[];
  readonly example: KindExample;
}

export interface ReviewState {
  readonly kinds: readonly ReviewKind[];
  readonly at: number;
  /** How many kinds this run shows: five, then five more for each More. */
  readonly shown: number;
  readonly picks: Readonly<Record<string, Shape>>;
  readonly phase: 'kind' | 'promos';
}

export type ReviewEvent = { type: 'keep' } | { type: 'change' } | { type: 'more' };

function humanize(kind: string): string {
  const words = kind.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function groupId(record: PanelRecord): string {
  return record.kind ? `kind:${record.kind}` : `job:${record.job}`;
}

function isShape(value: string): value is Shape {
  return (SHAPES as readonly string[]).includes(value);
}

/** The treatment most records have; a tie goes to the newest record's. Records are newest first. */
function commonShape(records: readonly PanelRecord[]): Shape {
  const counts = new Map<Shape, number>();
  for (const r of records) {
    if (isShape(r.treatment)) counts.set(r.treatment, (counts.get(r.treatment) ?? 0) + 1);
  }
  let best: Shape = 'line';
  let most = 0;
  for (const [shape, n] of counts) {
    if (n > most) {
      best = shape;
      most = n;
    }
  }
  return best;
}

function factNames(records: readonly PanelRecord[]): string[] {
  const withFacts = records.find(r => (r.facts?.length ?? 0) > 0);
  return withFacts?.facts?.map(f => f.name) ?? [];
}

function toKind(id: string, records: readonly PanelRecord[]): ReviewKind {
  const newest = records[0]!;
  const facts = factNames(records);
  const shapes = facts.length > 0 ? SHAPES : SHAPES.filter(s => s !== 'brief');
  const common = commonShape(records);
  const match: BlockMatch = newest.kind ? { kind: newest.kind } : { job: newest.job };
  return {
    id,
    match,
    label: newest.kind ? humanize(newest.kind) : (JOB_LABELS[newest.job] ?? humanize(newest.job)),
    count: records.length,
    shape: shapes.includes(common) ? common : 'line',
    shapes,
    facts,
    example: {
      sender: senderOf(newest),
      subject: newest.headers.subject,
      why: newest.why,
      date: newest.headers.date,
      unread: newest.headers.unread,
    },
  };
}

function isReviewable(record: PanelRecord, since: number): boolean {
  if (record.decidedBy === 'you') return false;
  if (record.kind === PROMO_KIND) return false;
  // Everything else is not a kind: promos and the rest sit there until you answer.
  if (!record.kind && record.job === 'other') return false;
  return record.headers.date >= since;
}

/** The kinds in the newest two weeks, most mail first; promos are their own question, your own choices are left be. */
export function buildKinds(records: readonly PanelRecord[], now: number): ReviewKind[] {
  const since = now - REVIEW_WINDOW_MS;
  const newestFirst = [...records].sort((a, b) => b.headers.date - a.headers.date);
  const groups = new Map<string, PanelRecord[]>();
  for (const r of newestFirst) {
    if (!isReviewable(r, since)) continue;
    const id = groupId(r);
    groups.set(id, [...(groups.get(id) ?? []), r]);
  }
  const kinds = [...groups].map(([id, list]) => toKind(id, list));
  return kinds.sort((a, b) => b.count - a.count || b.example.date - a.example.date);
}

/** With no kinds in the two weeks, the review is just the promos question. */
export function startReview(kinds: readonly ReviewKind[]): ReviewState {
  const shown = Math.min(KINDS_PER_ROUND, kinds.length);
  return { kinds, at: 0, shown, picks: {}, phase: shown > 0 ? 'kind' : 'promos' };
}

export function currentKind(state: ReviewState): ReviewKind | null {
  return state.phase === 'kind' ? (state.kinds[state.at] ?? null) : null;
}

export function pickOf(state: ReviewState, kind: ReviewKind): Shape {
  return state.picks[kind.id] ?? kind.shape;
}

function nextShape(kind: ReviewKind, shape: Shape): Shape {
  const i = kind.shapes.indexOf(shape);
  return kind.shapes[(i + 1) % kind.shapes.length] ?? kind.shape;
}

function keep(state: ReviewState): ReviewState {
  const at = state.at + 1;
  return at >= state.shown ? { ...state, at, phase: 'promos' } : { ...state, at };
}

function change(state: ReviewState, kind: ReviewKind): ReviewState {
  return { ...state, picks: { ...state.picks, [kind.id]: nextShape(kind, pickOf(state, kind)) } };
}

function more(state: ReviewState): ReviewState {
  if (!hasMore(state)) return state;
  const shown = Math.min(state.kinds.length, state.shown + KINDS_PER_ROUND);
  return { ...state, shown, phase: 'kind' };
}

export function reviewReduce(state: ReviewState, event: ReviewEvent): ReviewState {
  if (event.type === 'more') return more(state);
  const kind = currentKind(state);
  if (!kind) return state;
  return event.type === 'keep' ? keep(state) : change(state, kind);
}

export function hasMore(state: ReviewState): boolean {
  return state.phase === 'promos' && state.shown < state.kinds.length;
}

/** "Updates, as a brief". */
export function choiceLine(kind: ReviewKind, shape: Shape): string {
  return `${kind.label}, ${SHAPE_WORDS[shape]}`;
}

/** "2 of 5". */
export function positionLine(state: ReviewState): string {
  return `${state.at + 1} of ${state.shown}`;
}

let seq = 0;

async function readKindSection(host: PanelHost, section: string): Promise<readonly PanelRecord[]> {
  seq += 1;
  const req = `kinds-${seq}`;
  const answer = await host.request({
    v: PANEL_PROTOCOL_VERSION,
    type: 'readSection',
    req,
    section,
    limit: KIND_READ_LIMIT,
  });
  if (answer.type === 'section' && answer.req === req) return answer.records;
  throw new Error('kinds review: the core did not answer the read');
}

/** The kinds to review, or `null` when the core refuses or fails: then the review does not show. */
export async function loadKinds(host: PanelHost, now: number): Promise<ReviewKind[] | null> {
  try {
    const lists = await Promise.all(KIND_SECTIONS.map(s => readKindSection(host, s)));
    return buildKinds(lists.flat(), now);
  } catch {
    return null;
  }
}

/** The review's reads from a panel host: the fake one in tests and preview states. */
export function panelKinds(host: PanelHost): (now: number) => Promise<ReviewKind[] | null> {
  return now => loadKinds(host, now);
}

/** Focus (F12): the filled button, again for each kind and for the promos question. */
export function reviewFocus(state: ReviewState) {
  const label = state.phase === 'kind' ? KINDS_COPY.keep : KINDS_COPY.promosHide;
  return {
    focusKey: `firstSync:kinds:${state.phase}:${state.at}`,
    focus: { kind: 'button' as const, label },
    keepUserFocus: true as const,
  };
}

/** The review's Return: keep this kind's pick, or keep promos hidden. */
export function reviewMain(state: ReviewState): 'keep' | 'hidePromos' {
  return state.phase === 'kind' ? 'keep' : 'hidePromos';
}
