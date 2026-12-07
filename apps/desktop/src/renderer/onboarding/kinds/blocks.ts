/**
 * The settings blocks the kinds review writes (RETHINK Part 2, Part 3 items 12 and 16): one treatment file per kind you
 * answered, and the promos answer. `SettingsBlockWriter` is the only door. A write is the agent's `write_block`
 * arguments without the action (packages/engine/src/ai/impl/block-tool/tool.ts). In the app `live.ts` saves it
 * through the engine's block loader, so it shows in Settings → Blocks with its history; tests and preview states use
 * the fake in `fakeBlocks.ts`. A kind that has one of our default files is written under that name, so keeping our
 * pick edits ours instead of adding a second treatment for the same mail.
 */

export type Shape = 'line' | 'brief' | 'full' | 'hidden';

/** Which mail a block is for: one kind of machine mail, or one job when the mail has no kind. */
export type BlockMatch = { readonly kind: string } | { readonly job: string };

export interface TreatmentBlockJson {
  readonly match: BlockMatch;
  readonly shape: Shape;
  /** Only for a brief: the plain-word facts it must copy exactly. */
  readonly facts?: readonly string[];
}

export interface SectionBlockJson {
  readonly title: string;
  readonly match: BlockMatch;
}

/** One settings file, whole: it replaces your copy, or ours, of the file with that name. */
export type SettingsBlockWrite =
  | {
      readonly kind: 'treatment';
      readonly name: string;
      readonly block: TreatmentBlockJson;
    }
  | {
      readonly kind: 'section';
      readonly name: string;
      readonly block: SectionBlockJson;
    };

/** The core's answer. `kept` is the history copy the write replaced, for Undo; a refusal's reason is never shown. */
export type BlockWriteResult =
  { readonly ok: true; readonly kept?: string } | { readonly ok: false; readonly reason: string };

export interface SettingsBlockWriter {
  write(write: SettingsBlockWrite): Promise<BlockWriteResult>;
}

/** The kind of machine mail promos carry in the record. */
export const PROMO_KIND = 'promo';

const NAME_MAX = 64;

/** Our default treatment file for each job (packages/engine/src/blocks/defaults/treatments/). */
const JOB_FILES: Readonly<Record<string, string>> = {
  ask: 'needsYou',
  update: 'updates',
  newPerson: 'newPeople',
  read: 'newsletters',
  record: 'records',
  other: 'everythingElse',
};

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** A file name the block tool accepts, in our defaults' style: "sign-in codes" is `signInCodes`. */
export function blockName(value: string): string {
  const words = value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const name = words.map((word, i) => (i === 0 ? word : capitalize(word))).join('');
  return (name || 'mail').slice(0, NAME_MAX);
}

function matchName(match: BlockMatch): string {
  if ('kind' in match) return blockName(match.kind);
  return JOB_FILES[match.job] ?? blockName(match.job);
}

/** The treatment file for one kind you answered. */
export function treatmentWrite(
  match: BlockMatch,
  shape: Shape,
  facts: readonly string[],
): SettingsBlockWrite {
  const block: TreatmentBlockJson =
    shape === 'brief' ? { match, shape, facts: [...facts] } : { match, shape };
  return { kind: 'treatment', name: matchName(match), block };
}

/** Show promos: a Promos section. Keep them hidden: promos are not shown, so they stay in Everything else. */
export function promosWrite(show: boolean): SettingsBlockWrite {
  const match = { kind: PROMO_KIND };
  return show
    ? { kind: 'section', name: 'promos', block: { title: 'Promos', match } }
    : { kind: 'treatment', name: 'promos', block: { match, shape: 'hidden' } };
}
