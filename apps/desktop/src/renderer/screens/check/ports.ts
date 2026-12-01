import type { PanelRecord } from '@aplos/contract/panels/protocol';

/**
 * Small typed interfaces for the engine's check-my-work and block-preview functions, which another worker is building
 * in parallel. `fakeHost.ts` provides an in-memory fake for tests and stories until the real engine wiring lands.
 */

export type CheckKind = 'hidden' | 'shortened' | 'unsure';

/** One recent sorter decision surfaced in Check my work (RETHINK.md Part 1 item 9, Part 3 item 12). */
export interface CheckItem {
  readonly record: PanelRecord;
  readonly kind: CheckKind;
  /** The section name shown in plain words, such as "Everything else" or "Updates". */
  readonly sectionTitle: string;
}

/** A one-key correction proposed for one conversation (RETHINK.md Part 3 item 32). */
export type CheckCorrection =
  | { readonly kind: 'showOnHome'; readonly section: 'needsYou'; readonly treatment: 'full' }
  | { readonly kind: 'showFull'; readonly treatment: 'full' }
  | { readonly kind: 'looksRight' };

export interface CheckActionResult {
  readonly ok: boolean;
  readonly reason?: string;
}

/** Engine port for Check my work. */
export interface CheckPort {
  listRecent(): Promise<readonly CheckItem[]>;
  applyCorrection(
    opId: string,
    conversationId: string,
    correction: CheckCorrection,
  ): Promise<CheckActionResult>;
  openConversation(conversationId: string): void;
}

/**
 * Matches the output shape of `previewBlock` in `packages/engine/src/blocks/check/preview.ts`
 * (the renderer never imports the engine directly).
 */
export interface BlockPreviewOutput {
  /** One plain-words sentence describing what the block does, e.g. "Archives mail from shop.example". */
  readonly summary: string;
  /** Extra plain-words lines (such as individual key bindings or color overrides). */
  readonly details: readonly string[];
}

/**
 * How the block file arrived:
 * - `new` / `changed`: a block file in the blocks folder (offers Keep and Undo).
 * - `shared`: a shared block file opened by the user (RETHINK Part 3 item 20 consent sheet: offers Add and Cancel;
 *   nothing applies before Add).
 */
export type BlockFileChange = 'new' | 'changed' | 'shared';

export type PreviewBlockKind =
  'rule' | 'section' | 'treatment' | 'theme' | 'keys' | 'home' | 'panel';

/**
 * How the record catches up when a block changes (RETHINK.md Part 3 item 33):
 * - `immediate`: fixed-field matches are redone at once over all mail, with no model.
 * - `batched`: topic matches and brief facts are redone for the last two weeks in batches under the daily cap.
 * - `none`: themes, keys, home order, or panels do not re-decide existing mail.
 */
export type BlockPreviewSpeed = 'immediate' | 'batched' | 'none';

export interface BlockPreviewSample {
  readonly conversationId: string;
  readonly sender: string;
  readonly subject: string;
  readonly dateLabel: string;
}

/**
 * Plain-words preview shown when a block file is new, changed, or shared (RETHINK.md Part 3 items 20 and 33).
 * Extends the `previewBlock` output shape (`summary`, `details`) with live counts, speed, samples, and permissions.
 */
export interface BlockPreview extends BlockPreviewOutput {
  readonly id: string;
  readonly fileName: string;
  readonly blockKind: PreviewBlockKind;
  readonly change: BlockFileChange;
  /** Number of existing conversations affected right now (omitted for theme/keys/home/panel). */
  readonly affectedNow?: number;
  readonly speed: BlockPreviewSpeed;
  /** Up to three sample conversations that match now. */
  readonly samples?: readonly BlockPreviewSample[];
  /** Extra permission lines for a panel manifest (RETHINK.md Part 3 items 14 and 20). */
  readonly permissions?: readonly string[];
  /** Present when the block file failed validation and cannot be kept or added (items 15, 18, 19, 25). */
  readonly invalidReason?: string;
}

/**
 * Engine port for Block preview on open.
 * For `new`/`changed` blocks: `keep` confirms and `undo` reverts.
 * For `shared` blocks (item 20 consent sheet): `add` installs (nothing applies before `add`), `cancel` closes without applying.
 */
export interface BlockPreviewPort {
  preview(blockId: string): Promise<BlockPreview>;
  keep(blockId: string, opId: string): Promise<CheckActionResult>;
  undo(blockId: string): Promise<CheckActionResult>;
  add?(blockId: string, opId: string): Promise<CheckActionResult>;
  cancel?(blockId: string): Promise<CheckActionResult>;
}

/** Suggested one-key correction for an item: hidden mail returns to Home; shortened mail shows in full. */
export function suggestedCorrectionFor(item: CheckItem): CheckCorrection {
  if (item.kind === 'hidden') {
    return { kind: 'showOnHome', section: 'needsYou', treatment: 'full' };
  }
  return { kind: 'showFull', treatment: 'full' };
}

/** Plain-words verb for a correction button (DESIGN.md §10: buttons are verbs). */
export function correctionLabel(correction: CheckCorrection): string {
  if (correction.kind === 'showOnHome') return 'Show on Home';
  if (correction.kind === 'showFull') return 'Show full email';
  return 'Looks right';
}

/** Plain-words status label for a Check item (icon + word, never color alone). */
export function checkKindLabel(item: CheckItem): string {
  if (item.kind === 'hidden') return `Hidden · ${item.sectionTitle}`;
  if (item.kind === 'shortened') {
    const shape = item.record.treatment === 'brief' ? 'Brief' : 'One line';
    return `Shortened · ${shape}`;
  }
  return `Unsure · ${item.sectionTitle}`;
}

/** Plain-words count for block previews: "1 conversation now", "12 conversations now". */
export function formatConversationCount(count: number): string {
  if (count === 0) return 'no conversations now';
  if (count === 1) return '1 conversation now';
  return `${count} conversations now`;
}

/** Single-line plain-words preview, e.g. "Archives mail from shop.example, 12 conversations now." */
export function describeBlockPreview(preview: BlockPreview): string {
  const base = preview.summary.replace(/\.$/, '');
  if (preview.affectedNow === undefined) {
    return `${base}.`;
  }
  return `${base}, ${formatConversationCount(preview.affectedNow)}.`;
}

/** Plain-words explanation of RETHINK.md Part 3 item 33's two speeds. */
export function describePreviewSpeed(speed: BlockPreviewSpeed): string | undefined {
  if (speed === 'immediate') {
    return 'Updates all mail at once using fixed fields, with no model.';
  }
  if (speed === 'batched') {
    return 'Checks the last two weeks in batches under your daily cap.';
  }
  return undefined;
}

/** Plain-words label for the block file badge, e.g. "New rule · shop-archive.json" or "Shared rule · shop-archive.json". */
export function describeBlockOrigin(preview: BlockPreview): string {
  const verb =
    preview.change === 'shared' ? 'Shared' : preview.change === 'new' ? 'New' : 'Changed';
  const kindLabels: Readonly<Record<PreviewBlockKind, string>> = {
    rule: 'rule',
    section: 'section',
    treatment: 'treatment',
    theme: 'theme',
    keys: 'keys',
    home: 'Home order',
    panel: 'panel',
  };
  return `${verb} ${kindLabels[preview.blockKind]} · ${preview.fileName}`;
}
