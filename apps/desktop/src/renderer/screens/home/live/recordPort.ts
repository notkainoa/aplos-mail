/**
 * What live Home needs from the core's record API (`mail.record`, the section-ordered record feed and `mail.correct`),
 * one record per conversation. Home reaches it only through the panel wall; this is the shape the wall's core reads.
 */
import type { PanelAction, PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import type { PanelAnswer } from '../../../shell/panels/wall';

export interface RecordPage {
  readonly records: readonly PanelRecord[];
  /** The cursor for the next page, absent on the last one. */
  readonly next?: string;
}

/** One push from the feed: record changes, and the `home` block's section order when it changed. */
export interface RecordFeedEvent {
  readonly changes?: readonly RecordChange[];
  readonly order?: readonly string[];
}

export interface RecordFeed {
  /** The section names in the resolver's `home` order. */
  order(): Promise<readonly string[]>;
  read(section: string, after: string | undefined, limit: number): Promise<RecordPage>;
  watch(listener: (event: RecordFeedEvent) => void): () => void;
}

export type CorrectAction = Extract<PanelAction, { op: 'correct' }>;

export interface RecordPort {
  record(conversationId: string): Promise<PanelRecord | undefined>;
  readonly feed: RecordFeed;
  correct(action: CorrectAction): Promise<PanelAnswer>;
}
