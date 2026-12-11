/**
 * What the user does, told to the engine so it can learn (RETHINK Part 1 item 8, `Record/learn`): a "See full email"
 * press and Done on a conversation still unread. Best effort only: a failed call never blocks the action and never
 * shows an error. Offers earned while no screen is subscribed are retained and persisted in `storage` until a
 * subscriber connects (`subscribeOffers`), so the engine's one-shot `asked` flag never loses an unseen offer.
 */
import type { Input, Output } from '@aplos/contract';
import type { Id, ThreadAction, ThreadRow } from './contract-shapes';

export type LearnSignal = Input<'Record/learn'>['signal'];
export type LearnOffer = Output<'Record/learn'>['offers'][number];

/** One answer with offers: the conversation and signal that earned them. */
export interface LearnedOffers {
  readonly conversationId: Id;
  readonly signal: LearnSignal;
  readonly offers: readonly LearnOffer[];
}

export type OffersListener = (learned: LearnedOffers) => void;

/** Smallest storage shape persistence needs; `localStorage` satisfies it, tests pass a fake. */
export interface OfferStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** Storage key for unseen learning offers waiting for a subscriber. */
export const PENDING_OFFERS_KEY = 'aplos.learn.pendingOffers';

const MAX_PENDING = 50;
const BULK_CONCURRENCY = 8;

export interface Learner {
  /** Tells the engine; settles with the offers (empty when the call failed), never rejects. */
  learn(conversationId: Id, signal: LearnSignal): Promise<readonly LearnOffer[]>;
  /** Done on rows as they were before it: each one still unread was cleared unread. */
  acted(action: ThreadAction, before: ReadonlyMap<Id, ThreadRow>): void;
  /** Conversations cleared unread by a committed Done: each told best effort. */
  clearedUnread(ids: readonly Id[]): void;
  subscribe(listener: OffersListener): () => void;
  /** Stops any in-flight bulk clearing wave when the data layer closes. */
  close(): void;
}

export interface LearnerDeps {
  call(args: Input<'Record/learn'>): Promise<Output<'Record/learn'>>;
  mint(prefix: string): string;
  /** Where unseen offers wait across reloads and reconnects; defaults to `localStorage` when available. */
  storage?: OfferStorage;
}

function defaultStorage(): OfferStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isOffer(value: unknown): value is LearnOffer {
  if (!isRecord(value)) return false;
  return (
    (value.scope === 'kind' || value.scope === 'sender') &&
    (value.kind === 'section' || value.kind === 'treatment') &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    typeof value.block === 'string'
  );
}

function isLearnedOffers(value: unknown): value is LearnedOffers {
  if (!isRecord(value)) return false;
  return (
    typeof value.conversationId === 'string' &&
    value.conversationId.length > 0 &&
    (value.signal === 'seeFull' || value.signal === 'clearedUnread') &&
    Array.isArray(value.offers) &&
    value.offers.length > 0 &&
    value.offers.every(isOffer)
  );
}

function readPending(storage: OfferStorage | undefined): LearnedOffers[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PENDING_OFFERS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isLearnedOffers).slice(-MAX_PENDING);
  } catch {
    return [];
  }
}

function writePending(storage: OfferStorage | undefined, items: readonly LearnedOffers[]): void {
  if (!storage) return;
  try {
    if (items.length === 0) {
      if (storage.removeItem) storage.removeItem(PENDING_OFFERS_KEY);
      else storage.setItem(PENDING_OFFERS_KEY, '[]');
      return;
    }
    storage.setItem(PENDING_OFFERS_KEY, JSON.stringify(items));
  } catch {
    /* storage failures never block learning or triage */
  }
}

const offerKey = (offer: LearnOffer): string => `${offer.kind}:${offer.name}`;

export function createLearner(deps: LearnerDeps): Learner {
  const storage = 'storage' in deps ? deps.storage : defaultStorage();
  const listeners = new Set<OffersListener>();
  let pending: LearnedOffers[] = readPending(storage);
  let closed = false;

  function enqueue(learned: LearnedOffers) {
    const seen = new Set(pending.flatMap(item => item.offers.map(offerKey)));
    const fresh = learned.offers.filter(offer => !seen.has(offerKey(offer)));
    if (fresh.length === 0) return;
    pending = [...pending, { ...learned, offers: fresh }].slice(-MAX_PENDING);
    writePending(storage, pending);
  }

  function tell(learned: LearnedOffers) {
    let delivered = false;
    for (const listener of [...listeners]) {
      try {
        listener(learned);
        delivered = true;
      } catch {
        /* the listener owns its errors */
      }
    }
    if (!delivered) enqueue(learned);
  }

  function flushTo(listener: OffersListener, isActive: () => boolean) {
    if (!isActive() || pending.length === 0) return;
    const batch = pending;
    pending = [];
    const remaining: LearnedOffers[] = [];
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i]!;
      if (!isActive()) {
        remaining.push(...batch.slice(i));
        break;
      }
      try {
        listener(item);
      } catch {
        remaining.push(item);
      }
    }
    if (remaining.length > 0) pending = [...remaining, ...pending].slice(-MAX_PENDING);
    writePending(storage, pending);
  }

  async function learn(conversationId: Id, signal: LearnSignal) {
    try {
      const args = { opId: deps.mint('op'), conversationId, signal };
      const { offers } = await deps.call(args);
      if (offers.length > 0) tell({ conversationId, signal, offers });
      return offers;
    } catch {
      return [];
    }
  }

  function clearedUnread(ids: readonly Id[]) {
    if (closed || ids.length === 0) return;
    const unique = [...new Set(ids)];
    if (unique.length <= BULK_CONCURRENCY) {
      for (const id of unique) void learn(id, 'clearedUnread');
      return;
    }
    let next = 0;
    const worker = async () => {
      while (!closed && next < unique.length) {
        const id = unique[next++]!;
        await learn(id, 'clearedUnread');
      }
    };
    for (let i = 0; i < BULK_CONCURRENCY; i++) void worker();
  }

  function acted(action: ThreadAction, before: ReadonlyMap<Id, ThreadRow>) {
    if (action.type !== 'done') return;
    const unread: Id[] = [];
    for (const [id, row] of before) if (row.unread) unread.push(id);
    clearedUnread(unread);
  }

  function subscribe(listener: OffersListener) {
    let active = true;
    const stop = () => {
      active = false;
      listeners.delete(listener);
    };
    listeners.add(listener);
    if (pending.length > 0) queueMicrotask(() => flushTo(listener, () => active));
    return stop;
  }

  function close() {
    closed = true;
  }

  return { learn, acted, clearedUnread, subscribe, close };
}
