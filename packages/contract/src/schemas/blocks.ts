import * as z from 'zod/mini';
import { choice, Count, EpochMs, line, messages, text } from './common';

/**
 * Settings blocks as Settings → Blocks reads them (RETHINK.md Part 3 items 15 to 22 and 28): the engine's block loader
 * answers them; the renderer's `BlocksSource` (`screens/settings/blocks/source.ts`) has the same shapes.
 */
export const BlockKind = choice(['section', 'treatment', 'rule', 'theme', 'keys']);
export const BlockFileKind = choice(['section', 'treatment', 'rule', 'theme', 'keys', 'home']);
const BlockName = line(200);
const Reason = text(2_000);

export const BlockRef = z.object({ kind: BlockFileKind, name: BlockName });

export const BlockEntry = z.object({
  kind: BlockKind,
  name: BlockName,
  title: z.optional(text(500)),
  origin: choice(['ours', 'yours', 'edited']),
  summary: Reason,
  originalUpdated: z.optional(z.boolean()),
  versions: Count,
});

export const BrokenBlock = z.object({
  kind: BlockFileKind,
  name: BlockName,
  reason: Reason,
  fallback: choice(['ours', 'none']),
  versions: Count,
});

/** A theme's colours by token name (`--accent`: `#1f5f8b`); a token left out keeps Paper's. Open, so a newer engine can add tokens. */
export const ThemeColours = z.record(
  line(64).check(z.regex(/^--[a-z0-9-]+$/, messages.text)),
  line(9).check(z.regex(/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, messages.text)),
);

/** The theme block the core and panels draw with (item 18): your own when one loads, otherwise absent for Paper. */
export const ActiveTheme = z.object({
  name: BlockName,
  light: ThemeColours,
  night: ThemeColours,
});

export const BlocksSnapshot = z.object({
  blocks: z.array(BlockEntry),
  broken: z.array(BrokenBlock),
  theme: z.optional(ActiveTheme),
});

export const BlockVersion = z.object({
  id: line(500),
  savedAt: EpochMs,
  summary: z.optional(Reason),
});

/** `kept` is the history copy of what the write replaced, for Undo (`Blocks/restore`). */
export const BlockWrite = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), kept: z.optional(line(500)) }),
  z.object({ ok: z.literal(false), reason: Reason }),
]);

/**
 * A change made outside Aplos (an editor, Finder, a coding agent) that the loader noticed, as its one plain line
 * ("New section Soccer.") and, when it can be undone, the history version that puts the file back (RETHINK.md Part 3
 * item 27). A file whose name cannot be a block's has no `ref`.
 */
export const BlockChange = z.object({
  line: Reason,
  ref: z.optional(BlockRef),
  undo: z.optional(line(500)),
  problem: z.optional(z.boolean()),
});

/** An edited default beside our updated original, each as the file's text (item 28 "compare"). */
export const BlockComparison = z.object({ mine: text(100_000), ours: text(100_000) });

/** How fast a block applies when added (RETHINK.md Part 3 item 33). */
export const BlockPreviewSpeed = choice(['immediate', 'batched', 'none']);

/** Plain-words preview of a block file after the loader's schema check, without writing to disk. */
export const BlockPreviewResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    summary: Reason,
    details: z.array(Reason),
    speed: BlockPreviewSpeed,
  }),
  z.object({ ok: z.literal(false), reason: Reason }),
]);

export type ActiveTheme = z.infer<typeof ActiveTheme>;
export type BlockRef = z.infer<typeof BlockRef>;
export type BlockChange = z.infer<typeof BlockChange>;
export type BlockComparison = z.infer<typeof BlockComparison>;
export type BlockPreviewSpeed = z.infer<typeof BlockPreviewSpeed>;
export type BlockPreviewResult = z.infer<typeof BlockPreviewResult>;
export type BlocksSnapshot = z.infer<typeof BlocksSnapshot>;
export type BlockVersion = z.infer<typeof BlockVersion>;
export type BlockWrite = z.infer<typeof BlockWrite>;
