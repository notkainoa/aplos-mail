// Which keys Home runs itself. The core's keys file says which chord is which command (PanelKeys); anything Home does
// not run goes back to the core as a `key` message.
import type { PanelKeys } from '@aplos/contract/panels/protocol';
import { chordFromEvent, chordId, parseChord } from '../../../commands/keys';
import type { KeyInput } from '../../../commands/types';
import { HOME_PANEL_MANIFEST } from './homePanelManifest';

export const HOME_LOCAL_COMMANDS = [
  'list.down',
  'list.up',
  'mail.open',
  'mail.done',
  'mail.later',
  'mail.toggleRead',
  'mail.trash',
  'mail.why',
  'mail.laneUp',
  'mail.laneDown',
  'list.select',
  'list.selectRange',
  'list.selectAll',
  'list.nextSection',
  'list.previousSection',
  'nextSection',
  'previousSection',
  'clearSelection',
] as const;
export type HomeCommand = (typeof HOME_LOCAL_COMMANDS)[number];

/** Contexts in the order they win: Home's own bindings over the shared list ones. */
const CONTEXTS = ['home', 'list'];
const RESERVED = new Set(['escape', 'meta+k', 'ctrl+k']);
const PREFIX = `${HOME_PANEL_MANIFEST.name}.`;

function localCommand(command: string): HomeCommand | null {
  const own = command.startsWith(PREFIX) ? command.slice(PREFIX.length) : command;
  return (HOME_LOCAL_COMMANDS as readonly string[]).includes(own) ? (own as HomeCommand) : null;
}

function idOf(chord: string): string | null {
  try {
    return chordId(parseChord(chord));
  } catch {
    return null;
  }
}

/** chord id → the command Home runs for it. */
export function homeKeymap(keys: PanelKeys): Map<string, HomeCommand> {
  const map = new Map<string, HomeCommand>();
  for (const context of [...CONTEXTS].reverse()) {
    for (const binding of keys.bindings) {
      if (binding.context !== context) continue;
      const command = localCommand(binding.command);
      const id = idOf(binding.chord);
      if (id !== null && command !== null) map.set(id, command);
      else if (id !== null) map.delete(id);
    }
  }
  return map;
}

export type KeyRoute =
  | { readonly to: 'panel'; readonly command: HomeCommand; readonly chord: string }
  | { readonly to: 'core'; readonly chord: string }
  | { readonly to: 'none' };

/** Where a keydown goes. Esc and ⌘K never reach here in the app (the core takes them first); if they do, Home leaves them. */
export function routeKey(keymap: ReadonlyMap<string, HomeCommand>, event: KeyInput): KeyRoute {
  const chord = chordFromEvent(event);
  if (chord === null) return { to: 'none' };
  const id = chordId(chord);
  if (RESERVED.has(id.toLowerCase())) return { to: 'none' };
  const command = keymap.get(id);
  if (command) return { to: 'panel', command, chord: id };
  return { to: 'core', chord: id };
}

/** The chords that run `command` in Home, in keymap insertion order (list-context chords precede Home-only ones). */
export function commandChords(
  keymap: ReadonlyMap<string, HomeCommand>,
  command: HomeCommand,
): string[] {
  return [...keymap].filter(([, bound]) => bound === command).map(([chord]) => chord);
}

/**
 * Resolves effective chords for `command` across Home's contexts (`home` overrides `list` per chord), returning
 * Home-context chords first and then unshadowed list chords, each in their original binding order.
 */
export function chordsForCommand(keys: PanelKeys, command: string): string[] {
  const effective = new Map<string, { readonly command: string; readonly context: string }>();
  for (const context of [...CONTEXTS].reverse()) {
    for (const binding of keys.bindings) {
      if (binding.context !== context) continue;
      const id = idOf(binding.chord);
      if (id !== null) {
        effective.delete(id);
        effective.set(id, { command: binding.command, context });
      }
    }
  }
  const byContext = (target: string) =>
    [...effective]
      .filter(([, entry]) => entry.context === target && entry.command === command)
      .map(([chord]) => chord);
  return CONTEXTS.flatMap(byContext);
}
