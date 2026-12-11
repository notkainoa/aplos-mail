import type { MetaWrite, StoreReader } from '../../store/port';
import { BLOCKS_REDO_AT_KEY, BLOCKS_REDO_KEY } from '../module';

/*
 * The slow redo's work kept in the store (B6e): the blocks it was for and the conversations still to ask, so the
 * work the daily cap stopped resumes after the cap resets or the engine restarts. A newer block change replaces it.
 */

export interface SavedRedo {
  /** The block set's content key (`blocksKey`); work for any other set is dropped. */
  blocks: string;
  /** The two-week window's start when the blocks changed. */
  since: number;
  /** Record ids (thread rows) still to ask, in queue order. */
  left: string[];
}

const isSaved = (v: unknown): v is SavedRedo => {
  const s = v as SavedRedo | null;
  return (
    typeof s?.blocks === 'string' &&
    typeof s.since === 'number' &&
    Array.isArray(s.left) &&
    s.left.every(id => typeof id === 'string')
  );
};

export function readSaved(q: Pick<StoreReader, 'get'>): SavedRedo | undefined {
  const row = q.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', BLOCKS_REDO_KEY);
  if (!row) return undefined;
  try {
    const parsed: unknown = JSON.parse(row.value);
    return isSaved(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The writes that keep `saved`, due again at `at` (the cap's next day); nothing left clears both keys. */
export function savedWrites(saved: SavedRedo | undefined, at?: number): MetaWrite[] {
  const keep = saved && saved.left.length > 0;
  return [
    { kind: 'meta', key: BLOCKS_REDO_KEY, value: keep ? JSON.stringify(saved) : null },
    {
      kind: 'meta',
      key: BLOCKS_REDO_AT_KEY,
      value: keep && at !== undefined ? String(at) : null,
    },
  ];
}

/** The next local midnight: the daily cap counts per local day (`localDay`). */
export function nextDayStart(now: number) {
  const at = new Date(now);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).getTime();
}
