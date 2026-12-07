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

/** The `home` file: Home's sections in order. */
export interface HomeBlockJson {
  readonly sections: readonly string[];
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
    }
  | {
      readonly kind: 'home';
      readonly name: 'home';
      readonly block: HomeBlockJson;
    };

/** The core's answer. `kept` is the history copy the write replaced, for Undo; a refusal's reason is never shown. */
export type BlockWriteResult =
  { readonly ok: true; readonly kept?: string } | { readonly ok: false; readonly reason: string };

export interface SettingsBlockWriter {
  write(write: SettingsBlockWrite): Promise<BlockWriteResult>;
}

/** The kind of machine mail promos carry in the record. */
export const PROMO_KIND = 'promo';

const PROMOS = 'promos';
const EVERYTHING_ELSE = 'everythingElse';
const KIND_SUFFIX = 'Kind';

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

const JOB_FILE_NAMES: ReadonlySet<string> = new Set(Object.values(JOB_FILES));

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

/** A kind named like one of our job files ("newsletters") gets its own file, so it never replaces the job's. */
function kindName(kind: string): string {
  const name = blockName(kind);
  if (!JOB_FILE_NAMES.has(name)) return name;
  return `${name.slice(0, NAME_MAX - KIND_SUFFIX.length)}${KIND_SUFFIX}`;
}

function matchName(match: BlockMatch): string {
  if ('kind' in match) return kindName(match.kind);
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

/** Home's order with Promos just before Everything else: a conversation goes to the first section that matches. */
export function homeWithPromos(order: readonly string[]): string[] {
  const rest = order.filter(name => name !== PROMOS);
  const at = rest.indexOf(EVERYTHING_ELSE);
  return at < 0 ? [...rest, PROMOS] : [...rest.slice(0, at), PROMOS, ...rest.slice(at)];
}

/**
 * The promos answer. Keep them hidden: a not-shown treatment, so they stay in Everything else. Show them: a Promos
 * section, shown as lines, placed before Everything else in Home's order (`order`, Home's sections as the core reads
 * them; without it the order is left alone).
 */
export function promosWrites(show: boolean, order: readonly string[]): SettingsBlockWrite[] {
  const match = { kind: PROMO_KIND };
  if (!show) return [{ kind: 'treatment', name: PROMOS, block: { match, shape: 'hidden' } }];
  const writes: SettingsBlockWrite[] = [
    { kind: 'section', name: PROMOS, block: { title: 'Promos', match } },
    { kind: 'treatment', name: PROMOS, block: { match, shape: 'line' } },
  ];
  if (order.length > 0) {
    writes.push({ kind: 'home', name: 'home', block: { sections: homeWithPromos(order) } });
  }
  return writes;
}
