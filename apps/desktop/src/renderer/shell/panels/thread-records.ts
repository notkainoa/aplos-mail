/**
 * A stand-in `RecordPort` until the engine's `mail.record` and `mail.correct` land: it fills a `PanelRecord` from the
 * thread row and "Why it's here", and a section correction becomes the row's lane move. How it's shown has nowhere to
 * be kept yet, so that correction is refused plainly.
 */
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import type { ThreadRow, WhyItsHere } from '../../data/contract-shapes';
import type { RecordPort } from './api-core';
import type { PanelAnswer } from './wall';

type Lane = ThreadRow['rank']['lane'];

const SECTION_OF_LANE: Readonly<Record<string, string>> = {
  do: 'needsYou',
  update: 'updates',
  low: 'everythingElse',
};
const LANE_OF_SECTION: Readonly<Record<string, Lane>> = {
  needsYou: 'do',
  updates: 'update',
};
const DECIDED_BY: Readonly<Record<string, PanelRecord['decidedBy']>> = {
  user: 'you',
  rule: 'facts',
  heuristic: 'facts',
  ai: 'thinking',
};
const NO_TREATMENT = 'Couldn’t change how it’s shown yet.';

export function sectionOfLane(lane: Lane): string {
  return SECTION_OF_LANE[lane] ?? 'everythingElse';
}

export function laneOfSection(section: string): Lane {
  return LANE_OF_SECTION[section] ?? 'low';
}

function whySentence(row: ThreadRow, why: WhyItsHere | undefined): string {
  if (why?.sentence) return why.sentence;
  return row.rank.source === 'user' ? 'You put it here.' : 'From who wrote and what it says.';
}

export function threadRecord(row: ThreadRow, why?: WhyItsHere): PanelRecord {
  const summary = row.summary.state === 'ready' ? row.summary.text : undefined;
  const lane = why?.lane ?? row.rank.lane;
  const source = why?.rankSource ?? row.rank.source;
  return {
    conversationId: row.id,
    accountId: row.accountId,
    decidedFrom: row.id,
    job: lane === 'do' ? 'ask' : 'read',
    section: sectionOfLane(lane),
    treatment: lane === 'low' ? 'line' : 'brief',
    ...(summary ? { short: summary } : {}),
    why: whySentence(row, why),
    sure: source !== 'ai',
    decidedBy: DECIDED_BY[source] ?? 'facts',
    ...(row.summary.model ? { model: row.summary.model } : {}),
    decidedAt: row.rank.rankedAt ?? row.lastDate,
    headers: {
      from: { name: row.fromName || undefined, address: row.participants[0]?.address },
      subject: row.subject,
      date: row.lastDate,
      unread: row.unread,
      messageCount: row.messageCount,
    },
  };
}

export interface ThreadRecordDeps {
  row(conversationId: string): ThreadRow | undefined;
  why(conversationId: string): Promise<WhyItsHere | undefined>;
  /** Moves the conversation to a lane through the screen's optimistic action; rejects when refused. */
  lane(conversationId: string, lane: Lane): Promise<unknown> | null;
}

async function whyOf(deps: ThreadRecordDeps, id: string): Promise<WhyItsHere | undefined> {
  try {
    return await deps.why(id);
  } catch {
    return undefined;
  }
}

async function moved(running: Promise<unknown> | null): Promise<PanelAnswer> {
  try {
    if (!running) throw new Error('gone');
    await running;
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Couldn’t move it.' };
  }
}

export function threadRecordPort(deps: ThreadRecordDeps): RecordPort {
  return {
    record: async id => {
      const row = deps.row(id);
      return row ? threadRecord(row, await whyOf(deps, id)) : undefined;
    },
    readSection: async () => ({ records: [] }),
    text: async () => [],
    correct: async correction => {
      if (correction.treatment) return { ok: false, reason: NO_TREATMENT };
      if (!correction.section) return { ok: true };
      return moved(deps.lane(correction.conversationId, laneOfSection(correction.section)));
    },
  };
}
