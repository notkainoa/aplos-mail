// A fake of the engine's record calls (`Record/home`, `Record/get`, `Record/correct`, #657): made-up records in
// memory, paged in the `home` order like the engine, and a `Record` state frame the test fires on each write.
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import type {
  HomeFeedPage,
  RecordCalls,
  RecordFix,
} from '../../../src/renderer/screens/home/live/homeFeed';

export const DEFAULT_ORDER = ['needsYou', 'updates', 'newPeople', 'waitingOn'] as const;

export interface FakeRecordApi extends RecordCalls {
  readonly records: Map<string, PanelRecord>;
  order: readonly string[];
  readonly pages: { after?: string; limit: number }[];
  readonly fixes: RecordFix[];
  refuseFixes: boolean;
  /** `Record/home` fails while set, as when the engine is away. */
  failHome: boolean;
  write(record: PanelRecord): void;
  remove(conversationId: string): void;
  /** The `Record` state frame: it names no ids. */
  onFrame(listener: () => void): () => void;
}

/** The listed sections, then any other section a record sits in, by name (as the engine orders them). */
export function feedOrder(listed: readonly string[], records: Iterable<PanelRecord>): string[] {
  const known = new Set(listed);
  const others = new Set<string>();
  for (const record of records) if (!known.has(record.section)) others.add(record.section);
  return [...listed, ...[...others].sort()];
}

function feedList(order: readonly string[], records: Iterable<PanelRecord>): PanelRecord[] {
  const rank = new Map(order.map((section, i) => [section, i]));
  return [...records].sort(
    (a, b) =>
      rank.get(a.section)! - rank.get(b.section)! ||
      b.headers.date - a.headers.date ||
      b.conversationId.localeCompare(a.conversationId),
  );
}

export function createFakeRecordApi(
  seed: readonly PanelRecord[],
  listed: readonly string[] = DEFAULT_ORDER,
): FakeRecordApi {
  const records = new Map(seed.map(record => [record.conversationId, record]));
  const frames = new Set<() => void>();
  const frame = () => queueMicrotask(() => frames.forEach(listener => listener()));
  const api: FakeRecordApi = {
    records,
    order: listed,
    pages: [],
    fixes: [],
    refuseFixes: false,
    failHome: false,
    async home({ after, limit }): Promise<HomeFeedPage> {
      api.pages.push({ ...(after === undefined ? {} : { after }), limit });
      if (api.failHome) throw new Error('engine away');
      const order = feedOrder(api.order, records.values());
      const list = feedList(order, records.values());
      const start = after === undefined ? 0 : Number(after);
      const page = list.slice(start, start + limit);
      const next = start + limit < list.length ? String(start + limit) : undefined;
      return structuredClone({ order, records: page, ...(next ? { next } : {}) });
    },
    async get(conversationId) {
      const record = records.get(conversationId);
      return record && structuredClone(record);
    },
    async correct(fix) {
      api.fixes.push(fix);
      const before = records.get(fix.conversationId);
      if (api.refuseFixes || !before) throw new Error('refused');
      api.write({ ...before, section: fix.section, treatment: fix.treatment, decidedBy: 'you' });
      return {};
    },
    write(record) {
      records.set(record.conversationId, record);
      frame();
    },
    remove(conversationId) {
      if (records.delete(conversationId)) frame();
    },
    onFrame(listener) {
      frames.add(listener);
      return () => frames.delete(listener);
    },
  };
  return api;
}
