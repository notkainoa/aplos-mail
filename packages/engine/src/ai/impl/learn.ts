import type { Input, Output } from '@aplos/contract';
import { ContractError } from '@aplos/contract/contract-error';
import { loadedBlocks } from '../../blocks/live/compiled';
import { fold } from '../../blocks/resolve/match';
import type { BlockFile, Match } from '../../blocks/types';
import type { MethodContext } from '../../methods/types';
import type { StorePort, StoreReader } from '../../store/port';
import { blockName, type BlockOffer, type OfferScope } from './correct';
import { backgroundGate, keyed } from './gate';
import { mayNameSender, receiptOf, target, wireOffers } from './record-api';

/*
 * Learning from what you do (RETHINK.md Part 1 item 8, lazy-loaded): each "See full email" press, and each conversation
 * you clear unread, is counted per kind, or per sender for mail from a person. One press changes nothing; after about
 * three conversations Aplos asks once, as a block offer like a correction's (`correct.ts`), and a yes writes the
 * treatment file through the block tooling, with history and Undo. Offers change only how mail is shown (its
 * treatment), never where it goes: section learning waits on an owner decision, and would be a third `LearnSignal`
 * whose offer is a section file. Counts live in `meta` under `learn:`, so a restart keeps them.
 */

export type LearnSignal = 'seeFull' | 'clearedUnread';

export interface Learning {
  accountId: string;
  remoteThreadId: string;
  signal: LearnSignal;
  /** Background AI can write short versions; with it off nothing is offered shorter. */
  aiOn: boolean;
  /** The caller may see addresses: a sender's tally may end in an offer. */
  senderAllowed: boolean;
  /** Kinds a treatment of yours already shows longer than a line: a line block would lose to it, so none is offered. */
  longer?: ReadonlySet<string>;
}

export interface LearnResult {
  seq: number;
  offers: BlockOffer[];
}

/** "After about three for the same kind" (item 8): three different conversations. */
export const ASK_AFTER = 3;
/** Conversations a tally remembers, so pressing twice on one email counts it once. */
const REMEMBERED = 20;
const PREFIX = 'learn:';
/** The shape each signal offers: never `hidden`, so a learned block never hides mail (wrongly hidden stays 0). */
const OFFERED: Readonly<Record<LearnSignal, 'full' | 'line'>> = {
  seeFull: 'full',
  clearedUnread: 'line',
};
/** Jobs that are a person's: never offered shorter (Part 1 item 7). */
const PERSON_JOBS = new Set(['ask', 'newPerson']);
/** The jobs a shortening block matches, so an ask of the same kind keeps its shape. */
const MACHINE_JOBS: Match['job'] = ['update', 'read', 'record', 'other'];

interface Tally {
  presses: number;
  threads: number[];
  asked: boolean;
}

interface Seen {
  [k: string]: string | number | null;
  thread_id: number;
  job: string;
  kind: string | null;
  treatment: string;
  decided_by: string;
  sender: string | null;
}

function seenOf(q: StoreReader, l: Learning) {
  return q.get<Seen>(
    `SELECT r.thread_id, r.job, r.kind, r.treatment, r.decided_by, m.from_addr AS sender
    FROM thread_record r JOIN threads t ON t.id = r.thread_id
    LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from
    WHERE t.account_id = ? AND t.remote_id = ?`,
    l.accountId,
    l.remoteThreadId,
  );
}

/** What the tally is kept per: the kind of machine mail; for "see full", a person's address. Shortening is per kind only. */
function scopeOf(seen: Seen, signal: LearnSignal): [OfferScope, string] | undefined {
  if (seen.kind) return ['kind', fold(seen.kind)];
  const sender = seen.sender && fold(seen.sender);
  if (signal === 'seeFull' && sender) return ['sender', sender];
  return undefined;
}

/**
 * Whether this conversation counts toward the ask. Corrections always win: one you set yourself never does. "See full"
 * counts mail shown shorter than in full; clearing unread counts machine mail still shown longer than a line.
 */
function counts(seen: Seen, signal: LearnSignal) {
  if (seen.decided_by === 'you') return false;
  if (signal === 'seeFull') return seen.treatment !== 'full';
  if (PERSON_JOBS.has(seen.job)) return false;
  return seen.treatment === 'full' || seen.treatment === 'brief';
}

function tallyOf(q: StoreReader, key: string): Tally {
  const text = q.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value;
  const fresh: Tally = { presses: 0, threads: [], asked: false };
  if (!text) return fresh;
  try {
    return { ...fresh, ...(JSON.parse(text) as Partial<Tally>) };
  } catch {
    return fresh;
  }
}

function offerFile(signal: LearnSignal, scope: OfferScope, value: string): BlockFile {
  const shape = OFFERED[signal];
  const match: Match =
    scope === 'sender'
      ? { sender: value }
      : signal === 'clearedUnread'
        ? { kind: value, job: MACHINE_JOBS }
        : { kind: value };
  return { kind: 'treatment', name: blockName(`${shape}-${value}`), block: { match, shape } };
}

function mayOffer(l: Learning, [scope, value]: [OfferScope, string]) {
  if (scope === 'sender' && !l.senderAllowed) return false;
  return l.signal === 'seeFull' || (l.aiOn && !l.longer?.has(value));
}

/** The tally after this press, and the offer it earns (once per tally). */
function next(q: StoreReader, l: Learning, seen: Seen) {
  const scope = scopeOf(seen, l.signal);
  const key = scope ? `${PREFIX}${l.signal}:${scope[0]}:${scope[1]}` : `${PREFIX}${l.signal}`;
  const tally = tallyOf(q, key);
  tally.presses += 1;
  if (scope && counts(seen, l.signal) && !tally.threads.includes(seen.thread_id))
    tally.threads = [...tally.threads, seen.thread_id].slice(-REMEMBERED);
  const offers: BlockOffer[] = [];
  if (scope && !tally.asked && tally.threads.length >= ASK_AFTER && mayOffer(l, scope)) {
    tally.asked = true;
    offers.push({ scope: scope[0], file: offerFile(l.signal, ...scope) });
  }
  return { write: { kind: 'meta' as const, key, value: JSON.stringify(tally) }, offers };
}

/** Counts one press in one commit; a replayed `opId` counts nothing and offers nothing. */
export function learn(store: StorePort, opId: string, l: Learning): LearnResult {
  const step = store.read(q => {
    const seen = seenOf(q, l);
    return seen && next(q, l, seen);
  });
  if (!step)
    throw new ContractError({ type: 'notFound', message: 'That conversation has no record yet.' });
  const { seq, replayed } = store.commit({ opId, origin: 'local', writes: [step.write] });
  return { seq, offers: replayed ? [] : step.offers };
}

const kindsOf = (kind: Match['kind']) =>
  kind === undefined ? [] : (Array.isArray(kind) ? kind : [kind as string]).map(fold);

async function longerKinds(ctx: MethodContext): Promise<ReadonlySet<string>> {
  const service = await ctx.services.blocks?.open();
  if (!service) return new Set();
  const longer = loadedBlocks(service.loader.current()).treatments.filter(
    t => t.origin === 'yours' && (t.block.shape === 'full' || t.block.shape === 'brief'),
  );
  return new Set(longer.flatMap(t => kindsOf(t.block.match.kind)));
}

/** Background AI that can write short versions for this account: on, consented, allowed, with a key. */
function aiOn(ctx: MethodContext, accountId: string) {
  const gate = backgroundGate(ctx.services, 'summaries', accountId);
  return gate.ok && keyed(ctx.services, gate.model);
}

export async function recordLearn(
  args: Input<'Record/learn'>,
  ctx: MethodContext,
): Promise<Output<'Record/learn'>> {
  const store = ctx.services.store;
  const { accountId, remoteId } = store.read(q => target(q, args.conversationId));
  const longer = await longerKinds(ctx);
  const result = learn(store, args.opId, {
    accountId,
    remoteThreadId: remoteId,
    signal: args.signal,
    aiOn: aiOn(ctx, accountId),
    senderAllowed: mayNameSender(ctx),
    longer,
  });
  return {
    receipt: receiptOf(store, args.opId, result.seq, false),
    offers: wireOffers(result.offers, ctx),
  };
}
