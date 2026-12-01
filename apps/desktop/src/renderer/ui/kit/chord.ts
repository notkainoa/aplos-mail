import type { ChordText } from '@aplos/contract/panels/kit';

/** A chord in the keys file's syntax, split for display: modifier glyphs in macOS order, then the key. */
export interface ChordParts {
  readonly mods: readonly string[];
  readonly key: string;
}

const MOD_ORDER = ['⌃', '⌥', '⇧', '⌘'] as const;

const MOD_GLYPH: Readonly<Record<string, string>> = {
  ctrl: '⌃',
  control: '⌃',
  alt: '⌥',
  option: '⌥',
  opt: '⌥',
  shift: '⇧',
  meta: '⌘',
  cmd: '⌘',
  command: '⌘',
  mod: '⌘',
};

const KEY_NAME: Readonly<Record<string, string>> = {
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  enter: '↩',
  return: '↩',
  escape: 'Esc',
  esc: 'Esc',
  tab: 'Tab',
  space: 'Space',
  ' ': 'Space',
  backspace: '⌫',
  delete: '⌦',
  pageup: 'Page Up',
  pagedown: 'Page Down',
  home: 'Home',
  end: 'End',
};

const ARIA_MOD: Readonly<Record<string, string>> = {
  '⌃': 'Control',
  '⌥': 'Alt',
  '⇧': 'Shift',
  '⌘': 'Meta',
};

const ARIA_KEY: Readonly<Record<string, string>> = {
  '↑': 'ArrowUp',
  '↓': 'ArrowDown',
  '←': 'ArrowLeft',
  '→': 'ArrowRight',
  '↩': 'Enter',
  Esc: 'Escape',
  '⌫': 'Backspace',
  '⌦': 'Delete',
  'Page Up': 'PageUp',
  'Page Down': 'PageDown',
};

function splitChord(chord: ChordText): string[] {
  if (chord === '+') return ['+'];
  if (chord.endsWith('++')) return [...chord.slice(0, -2).split('+'), '+'];
  return chord.split('+');
}

function keyLabel(key: string): string {
  const named = KEY_NAME[key.toLowerCase()];
  if (named) return named;
  return key.length === 1 ? key.toUpperCase() : key;
}

/** "shift+r" → { mods: ['⇧'], key: 'R' }; "alt+ArrowDown" → { mods: ['⌥'], key: '↓' }. */
export function chordParts(chord: ChordText): ChordParts {
  const pieces = splitChord(chord.trim());
  const key = pieces.pop() ?? '';
  const mods = new Set(pieces.map(piece => MOD_GLYPH[piece.toLowerCase()]).filter(Boolean));
  return { mods: MOD_ORDER.filter(glyph => mods.has(glyph)), key: keyLabel(key) };
}

/** The chord as one keycap reads it: "⇧R", "⌥↓", "E". */
export function displayChord(chord: ChordText): string {
  const { mods, key } = chordParts(chord);
  return mods.join('') + key;
}

/** The chord in aria-keyshortcuts syntax ("Shift+R"), so a screen reader names the key. */
export function ariaChord(chord: ChordText): string {
  const { mods, key } = chordParts(chord);
  const names = mods.map(glyph => ARIA_MOD[glyph] ?? glyph);
  return [...names, ARIA_KEY[key] ?? (key === 'Space' ? 'Space' : key)].join('+');
}

/** A binding as the panel reads it from the core's keys message. */
export interface KeyBinding {
  readonly context: string;
  readonly chord: ChordText;
  readonly command: string;
}

/** The chords bound to `command`, optionally only in `context`, in the keys file's order. */
export function chordsFor(
  bindings: readonly KeyBinding[],
  command: string,
  context?: string,
): ChordText[] {
  return bindings
    .filter(
      binding =>
        binding.command === command && (context === undefined || binding.context === context),
    )
    .map(binding => binding.chord);
}
