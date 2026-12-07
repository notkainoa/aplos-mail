import type { BlockPreviewResult, BlockRef, BlockWrite, Input, Output } from '@aplos/contract';

type BlockOffer = Output<'Record/correct'>['offers'][number];
type RecordTreatment = Input<'Record/correct'>['treatment'];

function toRecordTreatment(value: string): RecordTreatment {
  if (value === 'line' || value === 'brief' || value === 'full' || value === 'hidden') {
    return value;
  }
  return 'full';
}
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import type {
  BlockFileChange,
  BlockPreview,
  BlockPreviewPort,
  CheckActionResult,
  CheckCorrection,
  CheckItem,
  CheckPort,
} from './ports';

type EngineMethods =
  | 'Record/home'
  | 'Record/get'
  | 'Record/correct'
  | 'Record/undo'
  | 'Blocks/preview'
  | 'Blocks/save'
  | 'Blocks/restore';

/** Narrow contract client surface used by the live Check and Block preview ports. */
export interface LiveCheckEngineClient {
  call<M extends EngineMethods>(method: M, args: Input<M>): Promise<Output<M>>;
}

export interface LiveCheckUndo {
  readonly label: string;
  readonly undo: () => Promise<void>;
}

export interface LiveCheckPortOptions {
  readonly onOpenConversation?: (conversationId: string) => void;
  readonly onUndoable?: (entry: LiveCheckUndo) => void;
  readonly onOffers?: (offers: readonly BlockOffer[]) => void;
  readonly mintOpId?: (prefix: string) => string;
}

export interface LiveCheckPort extends CheckPort {
  /** Reads one conversation's current record via `Record/get`. */
  getRecord(conversationId: string): Promise<PanelRecord>;
}

const KNOWN_SECTIONS: Readonly<Record<string, string>> = {
  needsYou: 'Needs you',
  updates: 'Updates',
  newPeople: 'New people',
  waitingOn: 'Waiting on',
  everythingElse: 'Everything else',
};

const MAX_HOME_PAGES = 10;

let fallbackSeq = 0;

function defaultMintOpId(prefix: string): string {
  return `${prefix}-${Date.now()}-${++fallbackSeq}`;
}

function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null) {
    const body = (error as { body?: { message?: unknown } }).body;
    if (typeof body?.message === 'string' && body.message.length > 0) return body.message;
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) return message;
  }
  return fallback;
}

/** Human-readable section name from a block section identifier. */
export function formatSectionTitle(section: string): string {
  if (Object.hasOwn(KNOWN_SECTIONS, section)) return KNOWN_SECTIONS[section]!;
  const spaced = section
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim();
  return spaced.length > 0 ? spaced[0]!.toUpperCase() + spaced.slice(1) : section;
}

/** Classifies a real `PanelRecord` for Check my work; returns undefined when nothing needs checking. */
export function classifyCheckRecord(record: PanelRecord): CheckItem | undefined {
  if (record.decidedBy === 'you') return undefined;
  const sectionTitle = formatSectionTitle(record.section);
  if (record.treatment === 'hidden') return { record, kind: 'hidden', sectionTitle };
  if (record.treatment === 'line' || record.treatment === 'brief') {
    return { record, kind: 'shortened', sectionTitle };
  }
  if (!record.sure) return { record, kind: 'unsure', sectionTitle };
  return undefined;
}

/**
 * Live `CheckPort` backed by the engine's `Record/home`, `Record/get`, `Record/correct`, and `Record/undo` methods.
 */
export function createLiveCheckPort(
  client: LiveCheckEngineClient,
  options: LiveCheckPortOptions = {},
): LiveCheckPort {
  const mint = options.mintOpId ?? defaultMintOpId;

  return {
    async listRecent(): Promise<readonly CheckItem[]> {
      const items: CheckItem[] = [];
      let after: string | undefined;
      for (let page = 0; page < MAX_HOME_PAGES; page += 1) {
        const res = await client.call('Record/home', after ? { after } : {});
        for (const record of res.records) {
          const item = classifyCheckRecord(record);
          if (item) items.push(item);
        }
        if (!res.next) break;
        after = res.next;
      }
      return items.sort((a, b) => b.record.decidedAt - a.record.decidedAt);
    },

    async getRecord(conversationId: string): Promise<PanelRecord> {
      const { record } = await client.call('Record/get', { conversationId });
      return record;
    },

    async applyCorrection(
      opId: string,
      conversationId: string,
      correction: CheckCorrection,
    ): Promise<CheckActionResult> {
      try {
        const { record } = await client.call('Record/get', { conversationId });
        const section = correction.kind === 'showOnHome' ? correction.section : record.section;
        const treatment: RecordTreatment =
          correction.kind === 'showOnHome'
            ? correction.treatment
            : correction.kind === 'showFull'
              ? 'full'
              : toRecordTreatment(record.treatment);

        const result = await client.call('Record/correct', {
          opId,
          conversationId,
          section,
          treatment,
        });

        if (result.undo) {
          const undoToken = result.undo;
          const label =
            correction.kind === 'showOnHome'
              ? 'Shown on Home'
              : correction.kind === 'showFull'
                ? 'Shown in full'
                : 'Confirmed';
          options.onUndoable?.({
            label,
            undo: async () => {
              await client.call('Record/undo', { opId: mint('chk-undo'), undo: undoToken });
            },
          });
        }
        if (result.offers.length > 0) options.onOffers?.(result.offers);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          reason: errorMessage(error, 'Could not save that correction. Try again.'),
        };
      }
    },

    openConversation(conversationId: string): void {
      options.onOpenConversation?.(conversationId);
    },
  };
}

export interface LiveBlockDraft {
  readonly ref: BlockRef;
  readonly text: string;
  readonly change: BlockFileChange;
  readonly fileName?: string;
}

export interface LiveBlockPreviewPortOptions {
  readonly onApplied?: (keptVersionId?: string) => void;
  readonly onUndoable?: (entry: LiveCheckUndo) => void;
  readonly onClose?: () => void;
}

export interface LiveBlockPreviewPort extends BlockPreviewPort {
  /** The `.history/` version id kept by the most recent `add` or `keep`, if any. */
  lastKeptVersion(): string | undefined;
}

function defaultFileName(ref: BlockRef): string {
  return `${ref.name}.json`;
}

/**
 * Live `BlockPreviewPort` backed by `Blocks/preview` (real loader schema check + `previewBlock`),
 * `Blocks/save` (validated write via `loader.save` with `.history/`), and `Blocks/restore` (Undo).
 */
export function createLiveBlockPreviewPort(
  client: LiveCheckEngineClient,
  draft: LiveBlockDraft,
  options: LiveBlockPreviewPortOptions = {},
): LiveBlockPreviewPort {
  const fileName = draft.fileName ?? defaultFileName(draft.ref);
  let keptVersionId: string | undefined;

  async function writeBlock(): Promise<CheckActionResult> {
    try {
      const result: BlockWrite = await client.call('Blocks/save', {
        ref: draft.ref,
        text: draft.text,
      });
      if (!result.ok) return { ok: false, reason: result.reason };
      keptVersionId = result.kept;
      if (result.kept) {
        const versionId = result.kept;
        const label = draft.change === 'shared' ? `Added ${fileName}` : `Kept ${fileName}`;
        options.onUndoable?.({
          label,
          undo: async () => {
            await client.call('Blocks/restore', { ref: draft.ref, versionId });
          },
        });
      }
      options.onApplied?.(result.kept);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        reason: errorMessage(error, 'Aplos could not write that block file. Try again.'),
      };
    }
  }

  return {
    lastKeptVersion: () => keptVersionId,

    async preview(blockId: string): Promise<BlockPreview> {
      try {
        const res: BlockPreviewResult = await client.call('Blocks/preview', {
          ref: draft.ref,
          text: draft.text,
        });
        if (!res.ok) {
          return {
            id: blockId,
            fileName,
            blockKind: draft.ref.kind,
            change: draft.change,
            summary: 'This block file cannot be loaded.',
            details: [],
            speed: 'none',
            invalidReason: res.reason,
          };
        }
        return {
          id: blockId,
          fileName,
          blockKind: draft.ref.kind,
          change: draft.change,
          summary: res.summary,
          details: res.details,
          speed: res.speed,
        };
      } catch (error) {
        return {
          id: blockId,
          fileName,
          blockKind: draft.ref.kind,
          change: draft.change,
          summary: 'This block file cannot be loaded.',
          details: [],
          speed: 'none',
          invalidReason: errorMessage(error, 'Aplos could not check that block file.'),
        };
      }
    },

    keep: () => writeBlock(),
    add: () => writeBlock(),

    async undo(): Promise<CheckActionResult> {
      if (!keptVersionId) {
        options.onClose?.();
        return { ok: true };
      }
      try {
        const res = await client.call('Blocks/restore', {
          ref: draft.ref,
          versionId: keptVersionId,
        });
        if (!res.ok) return { ok: false, reason: res.reason };
        keptVersionId = undefined;
        options.onClose?.();
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          reason: errorMessage(error, 'Aplos could not undo that block change.'),
        };
      }
    },

    async cancel(): Promise<CheckActionResult> {
      options.onClose?.();
      return { ok: true };
    },
  };
}
