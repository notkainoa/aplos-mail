/**
 * The one plain line Aplos shows when a block file changes, whoever changed it (RETHINK.md Part 3 item 27), such as
 * "New section Soccer." beside an Undo button. Settings-free wording: the name is the file name.
 */
import type { BlockRef } from './paths';

export interface ChangeLine {
  /** The file's path in your folder, such as `sections/Soccer.json`. */
  path: string;
  /** Undefined for a file whose name cannot be a block's. */
  ref?: BlockRef;
  line: string;
  /** The history entry that puts the file back as it was; absent when Aplos cannot undo it (a file it cannot read). */
  undo?: string;
  /** True when the file was skipped (broken, unreadable or badly named). */
  problem?: boolean;
}

/** What a change did, for its line. */
export interface ChangeFacts {
  before: string | undefined;
  after: string | undefined;
  /** Whether one of our defaults has this name. */
  hasDefault: boolean;
  /** Why the new file is skipped, when it is. */
  problem?: string;
}

function subject(ref: BlockRef): string {
  return ref.kind === 'home' ? 'the Home order' : `${ref.kind} ${ref.name}`;
}

function capital(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function changeLine(ref: BlockRef, facts: ChangeFacts): string {
  const it = subject(ref);
  if (facts.after !== undefined && facts.problem !== undefined)
    return `${capital(it)} has a problem, so it is skipped: ${facts.problem}`;
  if (facts.after === undefined)
    return facts.hasDefault ? `${capital(it)} is back to the default.` : `Removed ${it}.`;
  if (facts.before === undefined && !facts.hasDefault)
    return ref.kind === 'home' ? 'New Home order.' : `New ${it}.`;
  return `Changed ${it}.`;
}

export function unreadableLine(ref: BlockRef): string {
  return `Aplos cannot read ${subject(ref)}, so it is skipped.`;
}

export function readableLine(ref: BlockRef): string {
  return `${capital(subject(ref))} can be read again.`;
}

export function editLine(ref: BlockRef): string {
  return `${capital(subject(ref))} is now your copy to edit.`;
}

export function badNameLine(folder: string, file: string): string {
  return `Skipped ${folder}${file}: ${BAD_NAME}`;
}

/** A badly named file someone deleted: it leaves Settings' skipped list. */
export function badNameGoneLine(path: string): string {
  return `Removed ${path}.`;
}

export const BAD_NAME =
  'a block file name uses only letters, digits, - and _ (up to 64, starting with a letter or digit), then .json.';
