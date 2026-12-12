import * as z from 'zod/mini';
import { choice, line, messages } from '../schemas/common';

/**
 * A panel's manifest (RETHINK.md Part 3 items 13, 14, 19 and 20): one JSON file in `panels/`, checked when it loads and
 * shown in plain words before it is added ("A panel that wants: the Soccer section, record only"). It is the whole of
 * what the panel may see and ask for; the core enforces it at the wall (protocol.ts). Every object is strict, so a
 * misspelt or newer permission field fails the check instead of being dropped.
 */

const slug = (max: number) => line(max).check(z.regex(/^[a-z][a-zA-Z0-9-]*$/, messages.text));

/** The panel's file name and registry prefix: `home`, `soccer-board`. */
export const PanelName = slug(64);
/** A section file's name (`needsYou`, `soccer`): the names the block loader accepts, `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`. */
export const SectionName = line(64).check(z.regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, messages.text));

/** Which mail: all of it, or only the named sections (item 14). */
export const PanelMail = z.union([
  z.literal('all'),
  z.array(SectionName).check(z.minLength(1, messages.option), z.maxLength(50, messages.option)),
]);
export type PanelMail = z.infer<typeof PanelMail>;

/** How much: the record only (item 31's fields, none of them the email's text), or the full text too (item 14). */
export const PANEL_DEPTHS = ['record', 'fullText'] as const;
export const PanelDepth = choice(PANEL_DEPTHS);
export type PanelDepth = z.infer<typeof PanelDepth>;

/**
 * Actions you cannot undo (item 8). A panel lists the ones it may ask for; the core asks you each time (unless you
 * switched asking off for this panel, a switch that lives in the core), and refuses any action not listed here.
 * Undoable actions are never listed: a panel may just do them.
 */
export const IRREVERSIBLE_ACTIONS = ['send', 'forward', 'deleteForever'] as const;
export const IrreversibleAction = choice(IRREVERSIBLE_ACTIONS);
export type IrreversibleAction = z.infer<typeof IrreversibleAction>;

/**
 * Actions that tell someone else but can be taken back for a moment: an invitation's answer. The core holds each one
 * like Undo Send, with an Undo toast, and acts when the window ends; your own Yes, Maybe or No on the panel is the
 * intent, so it never asks. A panel lists the ones it may ask for, and the core refuses any action not listed here.
 */
export const HELD_ACTIONS = ['rsvp'] as const;
export const HeldAction = choice(HELD_ACTIONS);
export type HeldAction = z.infer<typeof HeldAction>;

/** Keys the core always catches first and no keys file can bind (item 19; DESIGN.md §8). */
export const RESERVED_CHORDS = ['escape', 'meta+k', 'ctrl+k'] as const;

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  meta: 'meta',
  cmd: 'meta',
  command: 'meta',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
};
const MODIFIER_ORDER = ['meta', 'ctrl', 'alt', 'shift'];

/** "Cmd+K" → "meta+k", "Esc" → "escape", so every alias of a reserved key is caught. */
function reservedForm(chord: string): string {
  const parts = chord.trim().toLowerCase().split('+');
  const key = parts.pop() ?? '';
  const modifiers = parts.map(part => MODIFIER_ALIASES[part] ?? part);
  modifiers.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
  return [...modifiers, key === 'esc' ? 'escape' : key].join('+');
}

const notReserved = z.refine<string>(
  (chord: string) => !(RESERVED_CHORDS as readonly string[]).includes(reservedForm(chord)),
  'Esc and ⌘K belong to Aplos.',
);

/** A chord in the keys file's syntax ("e", "shift+r", "alt+ArrowDown"). */
export const Chord = line(40).check(z.minLength(1, messages.text), notReserved);

/**
 * A command the panel declares. It joins the registry (DESIGN.md §8) as `<panel name>.<id>`, so the palette lists it and
 * a keys file can bind it; `keys` are its default chords. The panel runs it itself when its key arrives, and the core
 * sends `command` when the palette picks it.
 */
export const PanelCommand = z.strictObject({
  id: line(64).check(z.regex(/^[a-z][a-zA-Z0-9]*$/, messages.text)),
  /** A plain phrase in DESIGN.md §10's voice. */
  label: line(80).check(z.minLength(1, messages.text)),
  keys: z.optional(z.array(Chord).check(z.maxLength(4, messages.option))),
  /** Registry contexts it is offered in (`list`, `reader`); absent means whenever the panel has focus. */
  contexts: z.optional(z.array(line(40)).check(z.maxLength(8, messages.option))),
});
export type PanelCommand = z.infer<typeof PanelCommand>;

export const PanelManifest = z.strictObject({
  name: PanelName,
  /** What the sidebar and Settings call it. */
  title: line(80).check(z.minLength(1, messages.text)),
  mail: PanelMail,
  depth: PanelDepth,
  commands: z.array(PanelCommand).check(
    z.maxLength(100, messages.option),
    z.refine(
      commands => new Set(commands.map(command => command.id)).size === commands.length,
      'Each command needs its own id.',
    ),
  ),
  irreversible: z.array(IrreversibleAction).check(z.maxLength(IRREVERSIBLE_ACTIONS.length)),
  held: z.optional(z.array(HeldAction).check(z.maxLength(HELD_ACTIONS.length))),
});
export type PanelManifest = z.infer<typeof PanelManifest>;
