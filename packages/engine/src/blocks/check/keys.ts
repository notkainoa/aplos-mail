/**
 * Keys block check (RETHINK.md Part 3 item 19, DESIGN.md §8).
 * Verifies every bound command exists in the registry, one key maps to one command per context
 * (duplicate keys in a context are skipped and named), and Esc and ⌘K can never be unbound.
 */
import type { CommandName, KeyChord, KeyContext, KeysBlock } from '../types';
import {
  CORE_COMMAND_MAP,
  toCommandMap,
  type CommandEntry,
  type CommandRegistry,
} from './commands';

export type KeyIssueKind = 'unknownCommand' | 'duplicateKey' | 'protectedKey';

export interface KeyIssue {
  readonly kind: KeyIssueKind;
  readonly context: KeyContext;
  readonly key: KeyChord;
  readonly commands?: readonly CommandName[];
  readonly reason: string;
}

export interface KeysCheckOptions {
  /** Allowed commands; defaults to the core DESIGN §8 registry. Panels pass `[...CORE_COMMANDS, ...panelCommands]`. */
  readonly commands?: CommandRegistry;
  /**
   * When true (default), checks that `global` keeps Esc (`nav.back`) and ⌘K (`app.palette`) bound.
   * Set to false for partial override files that merge onto the default keys file; rebinding Esc or ⌘K is still refused.
   */
  readonly requireProtected?: boolean;
}

export interface KeysCheckResult {
  readonly ok: boolean;
  /** Valid bindings that survived after skipping unknown commands, duplicate keys and invalid protected rebinds. */
  readonly bindings: Partial<Record<KeyContext, Readonly<Record<KeyChord, CommandName>>>>;
  readonly issues: readonly KeyIssue[];
  readonly reasons: readonly string[];
}

const MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'meta'] as const;
const DISPLAY_ORDER = ['meta', 'ctrl', 'alt', 'shift'] as const;

type Modifier = (typeof MODIFIER_ORDER)[number];

const MODIFIER_GLYPHS: Readonly<Record<Modifier, string>> = {
  ctrl: '⌃',
  alt: '⌥',
  shift: '⇧',
  meta: '⌘',
};

const NAMED_KEYS: Readonly<Record<string, string>> = {
  space: 'Space',
  enter: 'Enter',
  return: 'Enter',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
};

const KEY_GLYPHS: Readonly<Record<string, string>> = {
  Space: 'Space',
  Enter: 'Return',
  Escape: 'Esc',
  Tab: 'Tab',
  Backspace: '⌫',
  Delete: '⌦',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  Home: 'Home',
  End: 'End',
};

const PROTECTED_GLOBAL: readonly {
  readonly chord: KeyChord;
  readonly command: CommandName;
  readonly display: string;
}[] = [
  { chord: 'Escape', command: 'nav.back', display: 'Esc' },
  { chord: 'meta+k', command: 'app.palette', display: '⌘K' },
];

interface ParsedChord {
  readonly hold: boolean;
  readonly modifiers: ReadonlySet<Modifier>;
  readonly key: string;
}

function parseChordParts(raw: KeyChord): ParsedChord {
  const hold = raw.startsWith('hold ');
  const body = hold ? raw.slice(5) : raw;
  const parts =
    body === '+'
      ? ['+']
      : body.endsWith('++')
        ? [...body.slice(0, -2).split('+'), '+']
        : body.split('+');
  const rawKey = parts.pop() ?? '';
  const modifiers = new Set<Modifier>();
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'alt' || lower === 'shift' || lower === 'meta') {
      modifiers.add(lower);
    }
  }
  const named = NAMED_KEYS[rawKey.toLowerCase()];
  const key = named ?? ([...rawKey].length === 1 ? rawKey.toLowerCase() : rawKey);
  return { hold, modifiers, key };
}

/** Normalizes modifier order, key casing and aliases while keeping `hold ` distinct from a tap. */
export function canonicalChord(chord: KeyChord): KeyChord {
  const { hold, modifiers, key } = parseChordParts(chord);
  const prefix = MODIFIER_ORDER.filter(m => modifiers.has(m))
    .map(m => `${m}+`)
    .join('');
  return `${hold ? 'hold ' : ''}${prefix}${key}`;
}

/** Formats a chord for plain-words messages and Settings (e.g. `meta+k` -> `⌘K`, `hold r` -> `Hold R`). */
export function formatChord(chord: KeyChord): string {
  const { hold, modifiers, key } = parseChordParts(chord);
  const modText = DISPLAY_ORDER.filter(m => modifiers.has(m))
    .map(m => MODIFIER_GLYPHS[m])
    .join('');
  const keyText = KEY_GLYPHS[key] ?? ([...key].length === 1 ? key.toUpperCase() : key);
  return `${hold ? 'Hold ' : ''}${modText}${keyText}`;
}

function commandNameFor(
  command: CommandName,
  commands: ReadonlyMap<CommandName, CommandEntry>,
): string {
  const entry = commands.get(command);
  return entry ? `${entry.label} (${command})` : command;
}

function checkContextBindings(
  context: KeyContext,
  rawBindings: Readonly<Record<KeyChord, CommandName>>,
  commands: ReadonlyMap<CommandName, CommandEntry>,
  issues: KeyIssue[],
): Record<KeyChord, CommandName> {
  const byCanonical = new Map<KeyChord, { raw: KeyChord; command: CommandName }[]>();
  for (const [raw, command] of Object.entries(rawBindings)) {
    const canonical = canonicalChord(raw);
    const list = byCanonical.get(canonical);
    if (list) {
      list.push({ raw, command });
    } else {
      byCanonical.set(canonical, [{ raw, command }]);
    }
  }

  const kept: Record<KeyChord, CommandName> = {};
  for (const [canonical, entries] of byCanonical) {
    const display = formatChord(canonical);
    if (entries.length > 1) {
      const bound = entries.map(e => e.command);
      const named = bound.map(c => commandNameFor(c, commands)).join(' and ');
      issues.push({
        kind: 'duplicateKey',
        context,
        key: canonical,
        commands: bound,
        reason: `In ${context}, ${display} is used twice (${named}) — skipped.`,
      });
      continue;
    }

    const { command } = entries[0];
    if (!commands.has(command)) {
      issues.push({
        kind: 'unknownCommand',
        context,
        key: canonical,
        commands: [command],
        reason: `In ${context}, ${display} maps to unknown command "${command}" — skipped.`,
      });
      continue;
    }

    if (canonical === 'meta+k' && command !== 'app.palette') {
      issues.push({
        kind: 'protectedKey',
        context,
        key: canonical,
        commands: [command],
        reason: `⌘K can never be unbound or rebound (in ${context}, it tried to run ${commandNameFor(command, commands)}) — skipped.`,
      });
      continue;
    }

    if (context === 'global' && canonical === 'Escape' && command !== 'nav.back') {
      issues.push({
        kind: 'protectedKey',
        context,
        key: canonical,
        commands: [command],
        reason: `Esc can never be unbound or rebound in global (it tried to run ${commandNameFor(command, commands)}) — skipped.`,
      });
      continue;
    }

    kept[canonical] = command;
  }

  return kept;
}

/** Checks a schema-valid keys block against the command registry, duplicate-key rule and protected keys. */
export function checkKeys(block: KeysBlock, options: KeysCheckOptions = {}): KeysCheckResult {
  const commands = options.commands ? toCommandMap(options.commands) : CORE_COMMAND_MAP;
  const requireProtected = options.requireProtected ?? true;
  const issues: KeyIssue[] = [];
  const surviving: Partial<Record<KeyContext, Readonly<Record<KeyChord, CommandName>>>> = {};

  for (const [ctx, rawBindings] of Object.entries(block.bindings) as [
    KeyContext,
    Readonly<Record<KeyChord, CommandName>> | undefined,
  ][]) {
    if (!rawBindings) {
      continue;
    }
    const kept = checkContextBindings(ctx, rawBindings, commands, issues);
    if (Object.keys(kept).length > 0) {
      surviving[ctx] = kept;
    }
  }

  if (requireProtected) {
    const globalKept = surviving.global ?? {};
    for (const req of PROTECTED_GLOBAL) {
      if (globalKept[req.chord] !== req.command) {
        const alreadyReported = issues.some(
          i => i.kind === 'protectedKey' && i.context === 'global' && i.key === req.chord,
        );
        if (!alreadyReported) {
          issues.push({
            kind: 'protectedKey',
            context: 'global',
            key: req.chord,
            commands: [req.command],
            reason: `${req.display} can never be unbound (must stay bound to ${commandNameFor(req.command, commands)} in global).`,
          });
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    bindings: surviving,
    issues,
    reasons: issues.map(i => i.reason),
  };
}
