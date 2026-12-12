import type { PanelRecord } from '@aplos/contract/panels/protocol';

// Home's sections in home order (RETHINK.md Part 2). The core sends the `home` block's order; these four are the
// order until it does. Hidden conversations never reach a section here.
export interface HomeSection {
  readonly name: string;
  readonly label: string;
  /** ⌥↑ / ⌥↓ step a conversation between lanes; Waiting on is worked out from who wrote last, so it is not one. */
  readonly lane: boolean;
}

export type HomeSuggestionKind = 'reply' | 'done' | 'nudge' | 'link' | 'attachment' | 'calendar';

export interface HomeSuggestion {
  readonly kind: HomeSuggestionKind;
  readonly label: string;
  readonly isDone: boolean;
  readonly url?: string;
  readonly fromRecord?: boolean;
}

const KNOWN_ACTION_KINDS = new Set<string>([
  'reply',
  'done',
  'nudge',
  'link',
  'attachment',
  'calendar',
]);

function safeHttpsActionUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password)
      return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

/** The focus letter's primary Space action (DESIGN.md §7.2): uses the record's verified per-email action when present, else section default. */
export function suggestedActionFor(
  record: Pick<PanelRecord, 'section' | 'job' | 'action'>,
): HomeSuggestion {
  const custom = record.action;
  if (custom && KNOWN_ACTION_KINDS.has(custom.kind) && custom.label.trim()) {
    const kind = custom.kind as HomeSuggestionKind;
    const label = custom.label.trim();
    if (kind === 'link') {
      const url = safeHttpsActionUrl(custom.url);
      if (url) return { kind: 'link', label, isDone: false, url, fromRecord: true };
    } else {
      return { kind, label, isDone: kind === 'done', fromRecord: true };
    }
  }
  if (record.section === 'waitingOn')
    return { kind: 'nudge', label: 'Reply with a nudge', isDone: false };
  if (record.section === 'updates') return { kind: 'done', label: 'Done', isDone: true };
  if (record.section === 'needsYou' || record.section === 'newPeople')
    return { kind: 'reply', label: 'Reply', isDone: false };
  if (record.job === 'update' || record.job === 'record' || record.job === 'read')
    return { kind: 'done', label: 'Done', isDone: true };
  return { kind: 'reply', label: 'Reply', isDone: false };
}

export const HOME_SECTIONS: readonly HomeSection[] = [
  { name: 'needsYou', label: 'Needs you', lane: true },
  { name: 'updates', label: 'Updates', lane: true },
  { name: 'newPeople', label: 'New people', lane: true },
  { name: 'waitingOn', label: 'Waiting on', lane: false },
];

export const DEFAULT_ORDER: readonly string[] = HOME_SECTIONS.map(section => section.name);

function known(name: string): HomeSection | undefined {
  return HOME_SECTIONS.find(section => section.name === name);
}

/** A section the owner added in the `home` block reads as its name in words: `bigClients` is "Big clients". */
export function sectionLabel(name: string, overrides?: Readonly<Record<string, string>>): string {
  const custom = overrides && Object.hasOwn(overrides, name) ? overrides[name] : undefined;
  if (custom) return custom;
  const label = known(name)?.label;
  if (label) return label;
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

function isLane(name: string): boolean {
  return known(name)?.lane ?? true;
}

/** The lane one step up (delta -1) or down (+1) from `name` in `order`, or null at either end and outside the lanes. */
export function laneFrom(order: readonly string[], name: string, delta: -1 | 1): string | null {
  const lanes = order.filter(isLane);
  const index = lanes.indexOf(name);
  if (index < 0) return null;
  return lanes[index + delta] ?? null;
}
