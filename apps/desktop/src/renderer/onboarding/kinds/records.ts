/**
 * The kinds review in the app (RETHINK.md Part 2, Part 3 item 31): the kinds come from Home's records through
 * `Record/home`, page by page, and each answer is saved as one of your settings blocks through the engine's block
 * loader, so it shows in Settings → Blocks with its history and can be undone there. The shell binds the two calls.
 */
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import type { BlockWriteResult, SettingsBlockWrite } from './blocks';
import { buildKinds, type ReviewKind } from './kinds.model';
import type { KindsPorts } from './useKindsReview';

/** One `Record/home` page: pass `next` back as `after`. */
export interface HomePage {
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

/** Home's records, every page up to the cap. */
export async function readHomeRecords(read: ReadHome): Promise<PanelRecord[]> {
  const records: PanelRecord[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await read(
      after === undefined ? { limit: PAGE_LIMIT } : { after, limit: PAGE_LIMIT },
    );
    records.push(...answer.records);
    if (answer.next === undefined) break;
    after = answer.next;
  }
  return records;
}

/** The kinds from Home's records, or `null` when the core refuses the read: then the review does not show. */
export function homeKinds(read: ReadHome): KindsPorts['load'] {
  return async (now: number): Promise<ReviewKind[] | null> => {
    try {
      return buildKinds(await readHomeRecords(read), now);
    } catch {
      return null;
    }
  };
}

/** The file's text, as the agent's block tool writes it. */
export function blockText(write: SettingsBlockWrite): string {
  return `${JSON.stringify(write.block, null, 2)}\n`;
}

/** The review's ports over the engine: reads through `Record/home`, writes through the block loader. */
export function recordKindsPorts(calls: { readHome: ReadHome; save: SaveBlock }): KindsPorts {
  return {
    load: homeKinds(calls.readHome),
    writer: {
      write: write =>
        calls
          .save({ kind: write.kind, name: write.name }, blockText(write))
          .catch(() => ({ ok: false as const, reason: 'write failed' })),
    },
  };
}
