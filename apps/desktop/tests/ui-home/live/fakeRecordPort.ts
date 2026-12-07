// A fake of the core's record API (`mail.record`, the record feed, `mail.correct`) until it lands on next: made-up
// records in memory, served in pages per section, with a feed the test drives.
import type { PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import type {
  CorrectAction,
  RecordFeedEvent,
  RecordPort,
} from '../../../src/renderer/screens/home/live/recordPort';

export const DEFAULT_ORDER = ['needsYou', 'updates', 'newPeople', 'waitingOn'] as const;

export interface FakeRecordPort extends RecordPort {
  readonly records: Map<string, PanelRecord>;
  readonly corrected: CorrectAction[];
  readonly reads: { section: string; after?: string; limit: number }[];
  setOrder(order: readonly string[]): void;
  /** Writes the record as the engine would and pushes its change. */
  write(record: PanelRecord): void;
  remove(conversationId: string): void;
}

function changeFor(before: PanelRecord | undefined, after: PanelRecord): RecordChange {
  if (!before) return { change: 'added', record: after };
  if (before.section === after.section) return { change: 'moved', record: after };
  return { change: 'moved', record: after, from: before.section };
}

export function createFakeRecordPort(
  seed: readonly PanelRecord[],
  order: readonly string[] = DEFAULT_ORDER,
): FakeRecordPort {
  const records = new Map(seed.map(record => [record.conversationId, record]));
  const listeners = new Set<(event: RecordFeedEvent) => void>();
  let sections = [...order];
  const emit = (event: RecordFeedEvent) => {
    for (const listener of listeners) listener(structuredClone(event));
  };
  const port: FakeRecordPort = {
    records,
    corrected: [],
    reads: [],
    async record(conversationId) {
      const record = records.get(conversationId);
      return record && structuredClone(record);
    },
    feed: {
      async order() {
        return [...sections];
      },
      async read(section, after, limit) {
        port.reads.push({ section, after, limit });
        const all = [...records.values()].filter(record => record.section === section);
        const start = after ? all.findIndex(record => record.conversationId === after) + 1 : 0;
        const page = all.slice(start, start + limit);
        const more = start + limit < all.length;
        const next = more ? page[page.length - 1].conversationId : undefined;
        return structuredClone({ records: page, ...(next ? { next } : {}) });
      },
      watch(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    async correct(action) {
      port.corrected.push(action);
      const before = records.get(action.conversationId);
      if (!before) return { ok: false, reason: 'That conversation is gone.' };
      const after = {
        ...before,
        ...(action.section ? { section: action.section } : {}),
        ...(action.treatment ? { treatment: action.treatment } : {}),
        decidedBy: 'you' as const,
      };
      port.write(after);
      return { ok: true };
    },
    setOrder(next) {
      sections = [...next];
      emit({ order: sections });
    },
    write(record) {
      const change = changeFor(records.get(record.conversationId), record);
      records.set(record.conversationId, record);
      emit({ changes: [change] });
    },
    remove(conversationId) {
      const before = records.get(conversationId);
      if (!before) return;
      records.delete(conversationId);
      emit({ changes: [{ change: 'removed', conversationId, section: before.section }] });
    },
  };
  return port;
}
