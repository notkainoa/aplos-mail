/**
 * The settings blocks the kinds review writes (RETHINK Part 2, Part 3 items 12 and 16): one treatment file per kind you
 * answered, and the promos answer. `SettingsBlockWriter` is the only door. A write is the agent's `write_block`
 * arguments without the action (packages/engine/src/ai/impl/block-tool/tool.ts): the engine side runs
 * `runBlockTool` with `create`, or `edit` when the file is already there, and a file that already says the same is a
 * success. Until that is wired to this window, tests and preview states use the fake in `fakeBlocks.ts`.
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

/** The core's answer. A refusal's reason is for logs, never shown. */
export type BlockWriteResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface SettingsBlockWriter {
  write(write: SettingsBlockWrite): Promise<BlockWriteResult>;
}

/** The kind of machine mail promos carry in the record. */
export const PROMO_KIND = 'promo';

const NAME_MAX = 64;

/** A file name the block tool accepts: letters, digits, - and _, starting with a letter or digit. */
export function blockName(prefix: string, value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${prefix}-${slug || 'mail'}`.slice(0, NAME_MAX);
}

function matchName(match: BlockMatch): string {
  return 'kind' in match ? blockName('kind', match.kind) : blockName('job', match.job);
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
