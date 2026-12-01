/**
 * Plain-words preview of any settings block file (RETHINK.md Part 3 item 20).
 * Produces clear sentences Settings can show before adding a shared block or on a block card.
 */
import type { Job } from '../../ai/jobs';
import type {
  BlockFile,
  DateMatch,
  HomeOrder,
  KeyContext,
  KeysBlock,
  Match,
  OneOrMore,
  RuleAction,
  RuleBlock,
  SectionBlock,
  ThemeBlock,
  ThemeColours,
  TreatmentBlock,
} from '../types';
import {
  CORE_COMMAND_MAP,
  toCommandMap,
  type CommandEntry,
  type CommandRegistry,
} from './commands';
import { formatChord } from './keys';

export interface PreviewOptions {
  /** Command registry used to turn command ids into labels for keys blocks; defaults to the core registry. */
  readonly commands?: CommandRegistry;
}

export interface BlockPreview {
  /** One plain-words sentence describing what the block does. */
  readonly summary: string;
  /** Extra plain-words lines (such as individual key bindings or colour overrides). */
  readonly details: readonly string[];
}

const JOB_PHRASES: Readonly<Record<Job, string>> = {
  ask: 'mail that asks you for something',
  update: 'updates',
  read: 'newsletters',
  newPerson: 'mail from new people',
  record: 'receipts and records',
  other: 'everything else',
};

function toList<T>(value: OneOrMore<T>): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : [value as T];
}

function joinList(items: readonly string[], conjunction: 'and' | 'or'): string {
  if (items.length === 0) {
    return '';
  }
  if (items.length === 1) {
    return items[0];
  }
  if (items.length === 2) {
    return `${items[0]} ${conjunction} ${items[1]}`;
  }
  return `${items.slice(0, -1).join(', ')} ${conjunction} ${items[items.length - 1]}`;
}

function pluralDays(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}

function describeDate(date: DateMatch): string | null {
  const parts: string[] = [];
  if (date.newerThanDays !== undefined) {
    parts.push(
      date.newerThanDays === 1 ? 'from the last day' : `from the last ${date.newerThanDays} days`,
    );
  }
  if (date.olderThanDays !== undefined) {
    parts.push(`older than ${pluralDays(date.olderThanDays)}`);
  }
  return parts.length > 0 ? parts.join(' and ') : null;
}

/** Match plus optional `awaitingReply` added by B5, so preview compiles before or after B5 merges. */
export type PreviewMatch = Match & {
  readonly awaitingReply?: boolean;
};

/** Turns a block's `Match` picker into a plain-words noun phrase, such as "shipping mail" or "mail from shop.example". */
export function describeMatch(match: PreviewMatch): string {
  const kinds = match.kind !== undefined ? toList(match.kind) : [];
  const jobs = match.job !== undefined ? toList(match.job) : [];
  const qualifiers: string[] = [];

  if (match.sender !== undefined) {
    qualifiers.push(`from ${joinList(toList(match.sender), 'or')}`);
  }
  if (match.account !== undefined) {
    qualifiers.push(`in ${joinList(toList(match.account), 'or')}`);
  }
  if (match.label !== undefined) {
    qualifiers.push(`labelled ${joinList(toList(match.label), 'or')}`);
  }
  if (match.date !== undefined) {
    const datePhrase = describeDate(match.date);
    if (datePhrase) {
      qualifiers.push(datePhrase);
    }
  }
  if (match.writtenTo === true) {
    qualifiers.push('from people you have written to');
  } else if (match.writtenTo === false) {
    qualifiers.push('from senders you have not written to');
  }
  if (match.awaitingReply === true) {
    qualifiers.push("where you're waiting on a reply");
  } else if (match.awaitingReply === false) {
    qualifiers.push("where you're not waiting on a reply");
  }
  if (match.topic !== undefined) {
    qualifiers.push(`about "${match.topic}"`);
  }

  let subject: string;
  if (kinds.length > 0) {
    subject = `${joinList(kinds, 'or')} mail`;
    if (jobs.length > 0) {
      qualifiers.unshift(
        `in ${joinList(
          jobs.map(j => JOB_PHRASES[j]),
          'or',
        )}`,
      );
    }
  } else if (jobs.length > 0) {
    subject = joinList(
      jobs.map(j => JOB_PHRASES[j]),
      'or',
    );
  } else if (qualifiers.length === 0) {
    return 'all mail';
  } else {
    subject = 'mail';
  }

  if (qualifiers.length === 0) {
    return subject;
  }
  if (qualifiers.length === 1) {
    return `${subject} ${qualifiers[0]}`;
  }
  return `${subject} ${qualifiers[0]}, ${qualifiers.slice(1).join(', ')}`;
}

function previewSection(name: string, block: SectionBlock): BlockPreview {
  const heading = block.title ?? name;
  return {
    summary: `Section "${heading}": shows ${describeMatch(block.match)}`,
    details: [],
  };
}

function previewTreatment(block: TreatmentBlock): BlockPreview {
  const target = describeMatch(block.match);
  if (block.shape === 'brief') {
    return {
      summary: `Shows ${target} as a brief: ${block.facts.join(', ')}`,
      details: [],
    };
  }
  if (block.shape === 'line') {
    return { summary: `Shows ${target} as one line`, details: [] };
  }
  if (block.shape === 'full') {
    return { summary: `Shows ${target} in full`, details: [] };
  }
  return { summary: `Hides ${target}`, details: [] };
}

function describeSingleRuleAction(action: RuleAction, target: string): string {
  switch (action.do) {
    case 'archive':
      return `Archives ${target}`;
    case 'label':
      return `Labels ${target} as ${action.label}`;
    case 'markRead':
      return `Marks ${target} as read`;
    case 'snooze':
      return `Snoozes ${target} for ${pluralDays(action.days)}`;
    case 'pin':
      return `Pins ${target}`;
    case 'notify':
      return `Notifies you about ${target}`;
  }
}

function describeActionPhrase(action: RuleAction): string {
  switch (action.do) {
    case 'archive':
      return 'archives';
    case 'label':
      return `labels as ${action.label}`;
    case 'markRead':
      return 'marks as read';
    case 'snooze':
      return `snoozes for ${pluralDays(action.days)}`;
    case 'pin':
      return 'pins';
    case 'notify':
      return 'notifies you';
  }
}

function previewRule(block: RuleBlock): BlockPreview {
  const target = describeMatch(block.match);
  if (block.actions.length === 1) {
    return {
      summary: describeSingleRuleAction(block.actions[0], target),
      details: [],
    };
  }
  const phrases = block.actions.map(describeActionPhrase);
  return {
    summary: `For ${target}: ${joinList(phrases, 'and')}`,
    details: [],
  };
}

function summarizeThemeSide(mode: 'light' | 'night', colours: ThemeColours): string | null {
  const tokens = Object.keys(colours);
  if (tokens.length === 0) {
    return null;
  }
  const noun = tokens.length === 1 ? 'colour' : 'colours';
  const shown =
    tokens.length <= 3
      ? tokens.join(', ')
      : `${tokens.slice(0, 3).join(', ')} and ${tokens.length - 3} more`;
  return `${tokens.length} ${mode} ${noun} (${shown})`;
}

function previewTheme(name: string, block: ThemeBlock): BlockPreview {
  const parts = [
    summarizeThemeSide('light', block.light),
    summarizeThemeSide('night', block.night),
  ].filter((part): part is string => part !== null);

  const details: string[] = [];
  for (const [token, hex] of Object.entries(block.light)) {
    details.push(`Light ${token}: ${hex}`);
  }
  for (const [token, hex] of Object.entries(block.night)) {
    details.push(`Night ${token}: ${hex}`);
  }

  if (parts.length === 0) {
    return {
      summary: `Theme "${name}": uses the default light and night colours`,
      details,
    };
  }
  return {
    summary: `Theme "${name}": changes ${joinList(parts, 'and')}`,
    details,
  };
}

function previewKeys(
  name: string,
  block: KeysBlock,
  commands: ReadonlyMap<string, CommandEntry>,
): BlockPreview {
  const lines: string[] = [];
  for (const [context, map] of Object.entries(block.bindings) as [
    KeyContext,
    Readonly<Record<string, string>> | undefined,
  ][]) {
    if (!map) {
      continue;
    }
    for (const [chord, command] of Object.entries(map)) {
      const label = commands.get(command)?.label ?? command;
      lines.push(`${label}: ${formatChord(chord)} in ${context}`);
    }
  }

  if (lines.length === 0) {
    return { summary: `Keys "${name}": no key bindings`, details: [] };
  }
  const shown =
    lines.length <= 4
      ? lines.join('; ')
      : `${lines.slice(0, 4).join('; ')}; and ${lines.length - 4} more`;
  return {
    summary: `Keys "${name}": ${shown}`,
    details: lines,
  };
}

function previewHome(block: HomeOrder): BlockPreview {
  if (block.sections.length === 0) {
    return { summary: 'Home order: no sections', details: [] };
  }
  return {
    summary: `Home order: ${block.sections.join(', ')}`,
    details: [],
  };
}

/** Returns a plain-words preview of any schema-valid block file for Settings. */
export function previewBlock(file: BlockFile, options: PreviewOptions = {}): BlockPreview {
  switch (file.kind) {
    case 'section':
      return previewSection(file.name, file.block);
    case 'treatment':
      return previewTreatment(file.block);
    case 'rule':
      return previewRule(file.block);
    case 'theme':
      return previewTheme(file.name, file.block);
    case 'keys': {
      const commands = options.commands ? toCommandMap(options.commands) : CORE_COMMAND_MAP;
      return previewKeys(file.name, file.block, commands);
    }
    case 'home':
      return previewHome(file.block);
  }
}
