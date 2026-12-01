/**
 * Earlier versions in the hidden `.history/` folder (RETHINK.md Part 3 item 22). Every change keeps a timestamped
 * copy of the file as it was: `.history/sections/Soccer.20261130T200500000Z.json`, or `….absent` when there was no
 * file yet, so undoing "New section Soccer" removes it again. An entry's path is its id; undo copies it back.
 */
import { BLOCK_EXTENSION, BLOCK_FOLDERS, HISTORY_FOLDER } from '../folders';
import type { BlockFiles } from './files';
import { blockPath, HOME_NAME, msOfStamp, SETTINGS_KINDS, stampOf, type BlockRef } from './paths';

const ABSENT = '.absent';

export interface HistoryEntry {
  /** Pass to `undo` to put this version back. */
  id: string;
  ref: BlockRef;
  /** Epoch ms of the change that replaced this version. */
  at: number;
  /** There was no file before that change. */
  absent: boolean;
}

function historyFolder(ref: BlockRef): string {
  return ref.kind === 'home' ? HISTORY_FOLDER : `${HISTORY_FOLDER}${BLOCK_FOLDERS[ref.kind]}`;
}

const ENTRY = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.(\d{8}T\d{9}Z)(?:-\d+)?\.(json|absent)$/;

function refIn(folder: string, name: string): BlockRef | undefined {
  if (folder === '') return name === HOME_NAME ? { kind: 'home', name } : undefined;
  const kind = SETTINGS_KINDS.find(k => BLOCK_FOLDERS[k] === folder);
  return kind === undefined ? undefined : { kind, name };
}

/** The entry an id names, or undefined when it is not one. */
export function historyEntry(id: string): HistoryEntry | undefined {
  if (!id.startsWith(HISTORY_FOLDER)) return undefined;
  const rest = id.slice(HISTORY_FOLDER.length);
  const slash = rest.lastIndexOf('/');
  const m = ENTRY.exec(rest.slice(slash + 1));
  const at = m ? msOfStamp(m[2]) : undefined;
  const ref = m ? refIn(rest.slice(0, slash + 1), m[1]) : undefined;
  if (!m || at === undefined || ref === undefined) return undefined;
  return { id, ref, at, absent: m[3] === 'absent' };
}

/** Versions kept in the same millisecond are `name.stamp`, then `name.stamp-2`, `-3`…; a higher number is newer. */
function seqOf(id: string): number {
  const m = /-(\d+)\.(?:json|absent)$/.exec(id);
  return m ? Number(m[1]) : 1;
}

/** Every earlier version of one block, newest first. */
export async function listHistory(files: BlockFiles, ref: BlockRef): Promise<HistoryEntry[]> {
  blockPath(ref);
  const folder = historyFolder(ref);
  const names = await files.list(folder);
  const entries = names
    .filter(file => file.startsWith(`${ref.name}.`))
    .map(file => historyEntry(`${folder}${file}`))
    .filter((entry): entry is HistoryEntry => entry !== undefined);
  return entries.sort((a, b) => b.at - a.at || seqOf(b.id) - seqOf(a.id));
}

/** Keeps `before` (the file's text, or undefined for no file) and answers the new entry's id. */
export async function keepVersion(
  files: BlockFiles,
  ref: BlockRef,
  before: string | undefined,
  now: number,
): Promise<string> {
  const folder = historyFolder(ref);
  const taken = new Set(await files.list(folder));
  const ext = before === undefined ? ABSENT : BLOCK_EXTENSION;
  const isTaken = (base: string) =>
    taken.has(`${base}${BLOCK_EXTENSION}`) || taken.has(`${base}${ABSENT}`);
  const stamp = stampOf(now);
  let base = `${ref.name}.${stamp}`;
  for (let n = 2; isTaken(base); n++) base = `${ref.name}.${stamp}-${n}`;
  await files.write(`${folder}${base}${ext}`, before ?? '');
  return `${folder}${base}${ext}`;
}

/** The text an entry kept, or undefined when it records that there was no file. */
export async function readVersion(
  files: BlockFiles,
  entry: HistoryEntry,
): Promise<string | undefined> {
  if (entry.absent) return undefined;
  const text = await files.read(entry.id);
  if (text === undefined) throw new Error('that earlier version is gone');
  return text;
}
