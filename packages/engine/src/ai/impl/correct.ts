import type { BlockFile } from '../../blocks/types';
import { BLOCK_NAME } from '../../blocks/folders';
import type { StorePort, StoreReader } from '../../store/port';
import type { CorrectionWrite, RecordRestoreWrite, Treatment } from '../record';

/*
 * A correction and what it offers (RETHINK.md Part 3 items 15, 21, 22 and 32). The correction fixes one conversation
 * in the core; learning more is a block file, written only when you accept the offer. The block loader and the agent's
 * block tool implement `BlockWriter`; nothing here touches files.
 */

export type Correction = Omit<CorrectionWrite, 'kind'>;

/** "Do this for all from this sender" or "for all of this kind". */
export type OfferScope = 'sender' | 'kind';

export interface BlockOffer {
  scope: OfferScope;
  /** A section block for a section move, a treatment block for a shape change. */
  file: BlockFile;
}

/** Writes one block file, keeping the old version in `.history/`; `undo` copies it back. */
export interface BlockWriter {
  write(file: BlockFile): Promise<{ undo(): Promise<void> }>;
}

export interface CorrectionResult {
  seq: number;
  /** The inverse write, or null when this call changed nothing (a replayed `opId`, or the record already said so). */
  undo: RecordRestoreWrite | null;
  offers: BlockOffer[];
}

interface Decision {
  [k: string]: string | number | null;
  section: string;
  treatment: string;
  kind: string | null;
  facts_json: string | null;
}

interface Corrected extends Decision {
  thread_id: number;
  sender: string | null;
}

interface Prior {
  [k: string]: string | number | null;
  section: string | null;
  treatment: string | null;
  last: number | null;
}

/** Commits the correction; the undo and offers compare the record before it with the one it wrote. */
export function correct(store: StorePort, opId: string, c: Correction): CorrectionResult {
  const prior = store.read(q => priorOf(q, c));
  const { seq, replayed, changed } = store.commit({
    opId,
    origin: 'local',
    writes: [{ kind: 'correction', ...c }],
  });
  if (replayed || changed === 0) return { seq, undo: null, offers: [] };
  return store.read(q => {
    const now = correctedOf(q, c);
    const replaced = q.get<{ id: number }>(
      'SELECT id FROM thread_record_history WHERE thread_id = ? AND id > ? ORDER BY id LIMIT 1',
      now.thread_id,
      prior?.last ?? 0,
    );
    const undo: RecordRestoreWrite = {
      kind: 'recordRestore',
      accountId: c.accountId,
      remoteThreadId: c.remoteThreadId,
      historyId: replaced?.id ?? null,
    };
    return { seq, undo, offers: offersFor(now, prior) };
  });
}

function priorOf(q: StoreReader, c: Correction) {
  return q.get<Prior>(
    `SELECT r.section, r.treatment,
      (SELECT MAX(h.id) FROM thread_record_history h WHERE h.thread_id = t.id) AS last
    FROM threads t LEFT JOIN thread_record r ON r.thread_id = t.id
    WHERE t.account_id = ? AND t.remote_id = ?`,
    c.accountId,
    c.remoteThreadId,
  );
}

function correctedOf(q: StoreReader, c: Correction) {
  const now = q.get<Corrected>(
    `SELECT r.thread_id, r.section, r.treatment, r.kind, r.facts_json, m.from_addr AS sender
    FROM thread_record r JOIN threads t ON t.id = r.thread_id
    LEFT JOIN messages m ON m.account_id = t.account_id AND m.remote_id = r.decided_from
    WHERE t.account_id = ? AND t.remote_id = ?`,
    c.accountId,
    c.remoteThreadId,
  );
  if (!now) throw new Error(`Thread ${c.remoteThreadId} has no record`);
  return now;
}

/** One offer per scope the record can name (its sender, its kind) and per part you changed. */
function offersFor(now: Corrected, before: Prior | undefined): BlockOffer[] {
  const scopes: [OfferScope, string | null][] = [
    ['sender', now.sender?.toLowerCase() ?? null],
    ['kind', now.kind],
  ];
  const offers: BlockOffer[] = [];
  for (const [scope, value] of scopes) {
    if (!value) continue;
    const match = scope === 'sender' ? { sender: value } : { kind: value };
    if (now.section !== before?.section && BLOCK_NAME.test(now.section))
      offers.push({ scope, file: { kind: 'section', name: now.section, block: { match } } });
    const treatment = now.treatment !== before?.treatment && treatmentFile(now, value, match);
    if (treatment) offers.push({ scope, file: treatment });
  }
  return offers;
}

function treatmentFile(
  now: Decision,
  value: string,
  match: { sender: string } | { kind: string },
): BlockFile | undefined {
  const shape = now.treatment as Treatment;
  const name = blockName(`${shape}-${value}`);
  if (shape !== 'brief') return { kind: 'treatment', name, block: { match, shape } };
  const facts = factNames(now.facts_json);
  // A brief names the facts it must show; without any, it cannot be offered.
  if (!facts.length) return undefined;
  return { kind: 'treatment', name, block: { match, shape, facts } };
}

function factNames(json: string | null) {
  if (!json) return [];
  return (JSON.parse(json) as { name: string }[]).map(f => f.name);
}

/** A file name from a sender or kind: `hidden-news-shop-example`. */
export function blockName(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

/** A yes to an offer: one write through the writer, whose `undo` puts the old file back. */
export function acceptOffer(offer: BlockOffer, writer: BlockWriter) {
  return writer.write(offer.file);
}
