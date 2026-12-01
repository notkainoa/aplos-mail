import type { ModelRef } from '@aplos/contract';
import type { AiChatRequest, AiChatTurn, AiKeySource } from '../../ports/ai';
import type { LaneInput } from '../../ports/content';
import type { DecidedBy, Treatment } from '../record';

/** A section block with a topic in plain words ("my kid's soccer team"). */
export interface TopicSection {
  name: string;
  topic: string;
}

/** The treatment block that matches this conversation: its shape and, for a brief, the facts it names. */
export interface MatchedTreatment {
  shape: Treatment;
  facts?: readonly string[];
}

/** One email of the conversation, by remote id. */
export interface DeciderEmail {
  remoteId: string;
  text: string;
}

/** One conversation to decide, from its newest email (RETHINK.md Part 1 item 13). */
export interface DeciderItem {
  accountId: string;
  remoteThreadId: string;
  /** The newest email; its remote id becomes the record's `decidedFrom`. */
  newest: DeciderEmail;
  input: LaneInput;
  /** Earlier emails of the conversation, oldest first; only those after `seenUpTo` reach the model. */
  earlier?: readonly DeciderEmail[];
  /** The last email the owner saw. */
  seenUpTo?: string | null;
  topics?: readonly TopicSection[];
  treatment?: MatchedTreatment;
  /** The stored record's decider; a correction (`you`) is never replaced. */
  current?: { decidedBy: DecidedBy } | null;
}

/** The daily background cap in tokens, the shape of `settings.ai.dailyCap`. */
export interface DailyCap {
  enabled: boolean;
  tokens: number;
}

export interface DeciderConfig {
  /** Background AI on; off means the plain facts decide everything. */
  enabled: boolean;
  decisions: ModelRef;
  thinking: ModelRef;
  dailyCap: DailyCap;
  /** Conversations per request. */
  batchSize: number;
  /** A model answer counts as sure only at or above this stated confidence (placed by measurement). */
  sureAt: number;
  /** Providers whose key is marked paid in Settings → AI (paid Gemini does not train on inputs). */
  paid?: readonly string[];
}

/** Tokens spent per local day (`YYYY-MM-DD`), so the cap holds across batches and restarts. */
export interface DeciderUsage {
  spent(day: string): number;
  add(day: string, tokens: number): void;
}

/** The provider calls the decider needs: one chat call and where a provider's key comes from. */
export interface DeciderTransport {
  chat(req: AiChatRequest): Promise<AiChatTurn>;
  keySource(provider: ModelRef['provider']): AiKeySource;
}

export interface DeciderDeps {
  transport?: DeciderTransport;
  usage: DeciderUsage;
  now: () => number;
}
