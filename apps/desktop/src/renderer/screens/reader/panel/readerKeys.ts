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
export function chordTextOf(event: KeyInput): string | null {
  const chord = chordFromEvent(event);
  return chord ? chordId(chord) : null;
}
