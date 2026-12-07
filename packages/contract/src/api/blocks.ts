import * as z from 'zod/mini';
import { area } from '../registry/define';
import { Empty, line, text } from '../schemas/common';
import {
  BlockComparison,
  BlockPreviewResult,
  BlockRef,
  BlocksSnapshot,
  BlockVersion,
  BlockWrite,
} from '../schemas/blocks';

/** Settings → Blocks (RETHINK.md Part 3 items 15 to 22 and 28). A change on disk arrives as a `Blocks/changed` frame. */
export const blocks = area('blocks', {
  'Blocks/read': {
    summary: 'Every settings block in use, and every file Aplos skipped with its plain reason.',
    kind: 'query',
    scope: 'read',
    input: Empty,
    output: BlocksSnapshot,
  },
  'Blocks/history': {
    summary: "One block's earlier versions kept in `.history/`, newest first.",
    kind: 'query',
    scope: 'read',
    input: z.object({ ref: BlockRef }),
    output: z.object({ versions: z.array(BlockVersion) }),
  },
  'Blocks/compare': {
    summary:
      'Your copy of one of ours beside our original, each as the file text; `notFound` when either is missing.',
    kind: 'query',
    scope: 'read',
    input: z.object({ ref: BlockRef }),
    output: BlockComparison,
  },
  'Blocks/keepMine': {
    summary:
      'Keeps your copy and stops saying Aplos updated the original, until ours changes again.',
    kind: 'command',
    scope: 'admin',
    input: z.object({ ref: BlockRef }),
    output: BlockWrite,
  },
  'Blocks/reset': {
    summary: 'Reset to default: deletes your copy of one of ours, keeping it in history.',
    kind: 'command',
    scope: 'admin',
    audit: true,
    input: z.object({ ref: BlockRef }),
    output: BlockWrite,
  },
  'Blocks/save': {
    summary:
      "Saves one whole block file as yours: a new one, or your copy of ours, keeping what it replaced in history for Undo. The first run's kinds review writes its answers here.",
    kind: 'command',
    scope: 'admin',
    audit: true,
    input: z.object({ ref: BlockRef, text: text(64 * 1024) }),
    output: BlockWrite,
  },
  'Blocks/restore': {
    summary: 'Copies an earlier version back over the file, keeping the current one in history.',
    kind: 'command',
    scope: 'admin',
    audit: true,
    input: z.object({ ref: BlockRef, versionId: line(500) }),
    output: BlockWrite,
  },
  'Blocks/preview': {
    summary:
      "Runs the block loader's schema check and plain-words preview on a block file without writing it.",
    kind: 'query',
    scope: 'read',
    input: z.object({ ref: BlockRef, text: text(64 * 1024) }),
    output: BlockPreviewResult,
  },
});
