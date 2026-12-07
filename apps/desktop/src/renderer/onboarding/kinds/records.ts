/**
 * The kinds review in the app (RETHINK.md Part 2, Part 3 item 31): the kinds come from Home's records through
 * `Record/home`, page by page, and each answer is saved as one of your settings blocks through the engine's block
 * loader, so it shows in Settings → Blocks with its history and can be undone there. The shell binds the two calls.
 */
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import type { BlockWriteResult, SettingsBlockWrite } from './blocks';
import { buildKinds, KINDS_PER_ROUND, type ReviewKind } from './kinds.model';
import type { KindsPorts } from './useKindsReview';

/** One `Record/home` page: pass `next` back as `after`. */
export interface HomePage {
  /** Home's sections in order. */
  readonly order?: readonly string[];
  readonly records: readonly PanelRecord[];
  readonly next?: string | undefined;
}

export type ReadHome = (page: { after?: string; limit: number }) => Promise<HomePage>;

/** `Blocks/save`: one whole file as yours, through the engine's block loader. */
export type SaveBlock = (
  ref: { kind: SettingsBlockWrite['kind']; name: string },
  text: string,
) => Promise<BlockWriteResult>;

const PAGE_LIMIT = 500;
/** Enough for the two weeks the review looks at; older pages are not needed. */
const MAX_PAGES = 8;

export interface HomeRead {
  readonly order: readonly string[];
  readonly records: PanelRecord[];
}

/** Home's records, every page up to the cap, and Home's sections in order (from the first page). */
export async function readHomeRecords(read: ReadHome): Promise<HomeRead> {
  const records: PanelRecord[] = [];
  let order: readonly string[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await read(
      after === undefined ? { limit: PAGE_LIMIT } : { after, limit: PAGE_LIMIT },
    );
    if (page === 0) order = answer.order ?? [];
    records.push(...answer.records);
    if (answer.next === undefined) break;
    after = answer.next;
  }
  return { order, records };
}

/** The kinds from Home's records, or `null` when the core refuses the read: then the review does not show. */
export function homeKinds(
  read: ReadHome,
  onOrder: (order: readonly string[]) => void = () => undefined,
): KindsPorts['load'] {
  return async (now: number): Promise<ReviewKind[] | null> => {
    try {
      const home = await readHomeRecords(read);
      onOrder(home.order);
      return buildKinds(home.records, now);
    } catch {
      return null;
    }
  };
}

export const LOAD_TRIES = 10;
export const LOAD_RETRY_MS = 3_000;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * The kinds once the first sync has sorted enough mail: the newest mail can be in before its records are, so a read
 * with fewer than a round of kinds is tried again, a bounded number of times. A refused read stops at once.
 */
export async function loadSettled(
  load: KindsPorts['load'],
  now: number,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<ReviewKind[] | null> {
  let kinds = await load(now);
  for (let tries = 1; tries < LOAD_TRIES && kinds && kinds.length < KINDS_PER_ROUND; tries += 1) {
    await wait(LOAD_RETRY_MS);
    kinds = await load(now);
  }
  return kinds;
}

/** The file's text, as the agent's block tool writes it. */
export function blockText(write: SettingsBlockWrite): string {
  return `${JSON.stringify(write.block, null, 2)}\n`;
}

/** The review's ports over the engine: reads through `Record/home`, writes through the block loader. */
export function recordKindsPorts(calls: { readHome: ReadHome; save: SaveBlock }): KindsPorts {
  let order: readonly string[] = [];
  return {
    load: homeKinds(calls.readHome, read => {
      order = read;
    }),
    order: () => order,
    writer: {
      write: write =>
        calls
          .save({ kind: write.kind, name: write.name }, blockText(write))
          .catch(() => ({ ok: false as const, reason: 'write failed' })),
    },
  };
}
