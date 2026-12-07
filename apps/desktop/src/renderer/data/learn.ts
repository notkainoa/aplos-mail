/**
 * What the user does, told to the engine so it can learn (RETHINK Part 1 item 8, `Record/learn`): a "See full email"
 * press and Done on a conversation still unread. Best effort only: a failed call never blocks the action and never
 * shows an error. The offers an answer carries go to whoever listens (`subscribeOffers`); Home shows them.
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

export interface Learner {
  /** Tells the engine; settles with the offers (empty when the call failed), never rejects. */
  learn(conversationId: Id, signal: LearnSignal): Promise<readonly LearnOffer[]>;
  /** Done on rows as they were before it: each one still unread was cleared unread. */
  acted(action: ThreadAction, before: ReadonlyMap<Id, ThreadRow>): void;
  subscribe(listener: OffersListener): () => void;
}

export interface LearnerDeps {
  call(args: Input<'Record/learn'>): Promise<Output<'Record/learn'>>;
  mint(prefix: string): string;
}

export function createLearner(deps: LearnerDeps): Learner {
  const listeners = new Set<OffersListener>();

  function tell(learned: LearnedOffers) {
    for (const listener of [...listeners]) {
      try {
        listener(learned);
      } catch {
        /* the listener owns its errors */
      }
    }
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

  function acted(action: ThreadAction, before: ReadonlyMap<Id, ThreadRow>) {
    if (action.type !== 'done') return;
    for (const [id, row] of before) if (row.unread) void learn(id, 'clearedUnread');
  }

  function subscribe(listener: OffersListener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return { learn, acted, subscribe };
}
