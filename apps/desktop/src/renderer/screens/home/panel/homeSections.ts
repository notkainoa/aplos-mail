import type { PanelRecord } from '@aplos/contract/panels/protocol';

// Home's sections in home order (RETHINK.md Part 2). The core sends the `home` block's order; these four are the
// order until it does. Hidden conversations never reach a section here.
export interface HomeSection {
  readonly name: string;
  readonly label: string;
  /** ⌥↑ / ⌥↓ step a conversation between lanes; Waiting on is worked out from who wrote last, so it is not one. */
  readonly lane: boolean;
}

export interface HomeSuggestion {
  readonly kind: 'reply' | 'done' | 'nudge';
  readonly label: string;
  readonly isDone: boolean;
}

/** The focus letter's primary Space action (DESIGN.md §7.2): Reply on Needs you / New people, Done on Updates, Nudge on Waiting on. */
export function suggestedActionFor(record: Pick<PanelRecord, 'section' | 'job'>): HomeSuggestion {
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
