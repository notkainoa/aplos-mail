import type { ModelRef } from '@aplos/contract';
import type { AiChatRequest, AiChatTurn, AiKeySource } from '../../ports/ai';
import type { LaneInput } from '../../ports/content';
import type { Job } from '../jobs';
import type { DecidedBy, TopicMatch, Treatment } from '../record';
import type { StructuredExtractResult } from './structured-guard';

/** A section block with a topic in plain words ("my kid's soccer team"). */
export interface TopicSection {
  name: string;
  topic: string;
}

/** The treatment block that matches this conversation: its shape and, for a brief, the facts it names. */
export interface MatchedTreatment {
  shape: Treatment;
  facts?: readonly string[];
  /** The facts a brief cannot do without; absent means every named fact. */
  required?: readonly string[];
}

/**
 * The last sure decision on one kind of machine mail (Part 1 item 4): its job, section and treatment, and who made it.
 * A correction (`you`) is the owner's word for the whole kind.
 */
export interface KindDecision {
  job: Job;
  mailKind: string | null;
  section: string;
  treatment: Treatment;
  facts?: readonly string[];
  topics: readonly TopicMatch[] | null;
  decidedBy: DecidedBy;
  model: string | null;
}

/** What the model decided, for placing the conversation with the blocks. */
export interface Placeable {
  job: Job;
  mailKind: string | null;
  topics: readonly TopicMatch[] | null;
}

/** The section and the treatment the blocks give a decided conversation; `null` treatment means shown in full. */
export interface Placement {
  section: string | null;
  treatment: MatchedTreatment | null;
}

/** One email of the conversation, by remote id. */
export interface DeciderEmail {
  remoteId: string;
  text: string;
  /** Optional stored HTML for deterministic structured-fact pre-extraction (JSON-LD, tables). */
  html?: string;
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
  /** What to ask for; with `place`, the facts of every brief that could match, the final one is chosen after. */
  treatment?: MatchedTreatment;
  /** The blocks' section and treatment once the job, kind and topics are known; absent means the default shapes. */
  place?: (decided: Placeable) => Placement;
  /** The kinds of machine mail the blocks name, so the model's kind can match them. */
  kinds?: readonly string[];
  /** The last sure decision on machine mail of this kind (same sender, same subject shape); never for mail from people. */
  kindDecision?: KindDecision;
  /** The stored record's decider; a correction (`you`) is never replaced. */
  current?: { decidedBy: DecidedBy } | null;
  /** Pre-extracted structured facts when already computed so raw `html` can be released early. */
  extracted?: StructuredExtractResult;
  /** True when the newest message has file attachments (allows `attachment` primary action). */
  hasAttachments?: boolean;
  /** True when the reader sent this email to themselves in Inbox (e.g., a self-sent reminder). */
  selfSent?: boolean;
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
