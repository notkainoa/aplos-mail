/**
 * Key routing inside the reader panel (DESIGN.md §8). The core resolves the keys file and sends the bindings; a chord
 * bound in the reader (or in the lists, which the reader inherits) runs here, and anything else goes back to the core
 * as `key`. Esc and ⌘K never arrive: the core catches them first.
 */
import type { PanelKeys } from '@aplos/contract/panels/protocol';
import { chordFromEvent, chordId, parseChord } from '../../../commands/keys';
import type { KeyInput } from '../../../commands/types';

const CONTEXT_ORDER = ['reader', 'list'] as const;

function sameChordText(a: string, b: string): boolean {
  try {
    return chordId(parseChord(a)) === chordId(parseChord(b));
  } catch {
    return false;
  }
}

/** The command a chord runs in the reader, the reader's own bindings first. */
export function commandFor(keys: PanelKeys, chord: string): string | null {
  for (const context of CONTEXT_ORDER) {
    const hit = keys.bindings.find(b => b.context === context && sameChordText(b.chord, chord));
    if (hit) return hit.command;
  }
  return null;
}

/** The first chord bound to a command in the reader, so a button can hand the core what its key would. */
export function chordFor(keys: PanelKeys, command: string): string | null {
  for (const context of CONTEXT_ORDER) {
    const hit = keys.bindings.find(b => b.context === context && b.command === command);
    if (hit) return hit.chord;
  }
  return null;
}

/** A keydown as a keys-file chord ("alt+ArrowDown"), or null for lone modifiers and IME composition. */
const ACTIVATES = 'button, a[href], input, select, textarea, [contenteditable]';

/** Space and Return on a focused control are the control's own: they press it, not the mail suggestion. */
export function leftToControl(chord: string, target: EventTarget | null): boolean {
  if (chord !== 'Space' && chord !== 'Enter') return false;
  const element = target as { closest?: (selector: string) => unknown } | null;
  return typeof element?.closest === 'function' && element.closest(ACTIVATES) !== null;
}

export function chordTextOf(event: KeyInput): string | null {
  const chord = chordFromEvent(event);
  return chord ? chordId(chord) : null;
}

const LIST_KEYS: readonly (readonly [string, string])[] = [
  ['j', 'list.down'],
  ['ArrowDown', 'list.down'],
  ['k', 'list.up'],
  ['ArrowUp', 'list.up'],
  ['Space', 'mail.suggested'],
  ['e', 'mail.done'],
  ['l', 'mail.later'],
  ['d', 'mail.setDate'],
  ['b', 'mail.bookmark'],
  ['u', 'mail.toggleRead'],
  ['#', 'mail.trash'],
  ['r', 'mail.reply'],
  ['shift+r', 'mail.replyAll'],
  ['f', 'mail.forward'],
  ['.', 'list.more'],
  ['i', 'mail.why'],
  ['alt+ArrowUp', 'mail.laneUp'],
  ['alt+ArrowDown', 'mail.laneDown'],
];

const READER_KEYS: readonly (readonly [string, string])[] = [
  ['ArrowRight', 'mail.done'],
  ['ArrowLeft', 'mail.later'],
  ['j', 'reader.nextThread'],
  ['k', 'reader.previousThread'],
  ['ArrowDown', 'reader.nextMessage'],
  ['ArrowUp', 'reader.previousMessage'],
  ['o', 'reader.expand'],
  ['meta+f', 'reader.find'],
];

/** The reader's bindings from DESIGN.md §8, as the core would resolve them from the keys file. */
export const READER_DEFAULT_KEYS: PanelKeys = {
  bindings: [
    ...READER_KEYS.map(([chord, command]) => ({ context: 'reader', chord, command })),
    ...LIST_KEYS.map(([chord, command]) => ({ context: 'list', chord, command })),
  ],
};
