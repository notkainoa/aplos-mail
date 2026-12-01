// Home's sections in home order (RETHINK.md Part 2). Hidden conversations never reach a section here.
export interface HomeSection {
  readonly name: string;
  readonly label: string;
  /** ⌥↑ / ⌥↓ step a conversation between lanes; Waiting on is worked out from who wrote last, so it is not one. */
  readonly lane: boolean;
}

export const HOME_SECTIONS: readonly HomeSection[] = [
  { name: 'needsYou', label: 'Needs you', lane: true },
  { name: 'updates', label: 'Updates', lane: true },
  { name: 'newPeople', label: 'New people', lane: true },
  { name: 'waitingOn', label: 'Waiting on', lane: false },
];

export function sectionIndex(name: string): number {
  return HOME_SECTIONS.findIndex(section => section.name === name);
}

export function sectionLabel(name: string): string {
  return HOME_SECTIONS[sectionIndex(name)]?.label ?? name;
}

/** The lane one step up (delta -1) or down (+1) from `name`, or null at either end and outside the lanes. */
export function laneFrom(name: string, delta: -1 | 1): string | null {
  const lanes = HOME_SECTIONS.filter(section => section.lane);
  const index = lanes.findIndex(section => section.name === name);
  if (index < 0) return null;
  return lanes[index + delta]?.name ?? null;
}
