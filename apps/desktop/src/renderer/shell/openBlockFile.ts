/**
 * Main delivers a `.json` block or panel file opened from the OS (`open-file`, first-launch argv, or second-instance;
 * RETHINK.md Part 3 item 20). The listener is typed (`only: ['open-block-file']`), so it never takes the deep-link,
 * command and prepare-close events held for the app's own first plain subscribe, and preload's event hub holds the
 * event for it if it arrives before this mounts.
 */
import type { BlockRef } from '@aplos/contract';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import type { SheetArgs } from './index';
import { getSheet, subscribeSheet } from './store-sheet';

type BlockKind = BlockRef['kind'];
export const MAX_OPEN_BLOCK_CHARS = 64 * 1024;
const MAX_QUEUED_PREVIEWS = 16;
const VALID_BLOCK_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface OpenBlockFileBridge {
  subscribe(
    listener: (event: { type: string; payload?: unknown }) => void,
    options?: { only?: readonly string[] },
  ): () => void;
}

const BLOCK_KINDS: ReadonlySet<string> = new Set([
  'section',
  'treatment',
  'rule',
  'theme',
  'keys',
  'home',
]);

function isValidBlockName(kind: BlockKind, name: string): boolean {
  return kind === 'home' ? name === 'home' : VALID_BLOCK_NAME.test(name);
}

/** Validates main's `open-block-file` payload and turns it into `openBlockPreview` sheet args. */
export function parseOpenBlockFile(raw: unknown): SheetArgs['blockPreview'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const payload = raw as Record<string, unknown>;
  if (payload.kind === 'block') {
    const ref = payload.ref as Record<string, unknown> | null | undefined;
    if (
      !ref ||
      typeof ref !== 'object' ||
      Array.isArray(ref) ||
      typeof ref.kind !== 'string' ||
      !BLOCK_KINDS.has(ref.kind) ||
      typeof ref.name !== 'string' ||
      !isValidBlockName(ref.kind as BlockKind, ref.name) ||
      typeof payload.text !== 'string' ||
      payload.text.length > MAX_OPEN_BLOCK_CHARS
    ) {
      return undefined;
    }
    return {
      ref: { kind: ref.kind as BlockKind, name: ref.name },
      text: payload.text,
      change: 'shared',
    };
  }
  if (payload.kind === 'panel') {
    const parsed = PanelManifest.safeParse(payload.manifest);
    if (parsed.success) return { kind: 'panel', manifest: parsed.data };
    const name =
      typeof payload.name === 'string' && payload.name.trim().length > 0 ? payload.name : 'panel';
    return {
      kind: 'invalid',
      name,
      reason: parsed.error.issues[0]?.message ?? 'That panel manifest is not valid.',
    };
  }
  if (payload.kind === 'invalid') {
    const name =
      typeof payload.name === 'string' && payload.name.trim().length > 0 ? payload.name : 'block';
    const reason =
      typeof payload.reason === 'string' && payload.reason.trim().length > 0
        ? payload.reason
        : 'Aplos could not open that block file.';
    return { kind: 'invalid', name, reason };
  }
  return undefined;
}

/**
 * Subscribes for `open-block-file` events; each valid one opens the preview sheet in FIFO order,
 * queuing additional files while a preview sheet is already open so batch opens never drop earlier files.
 */
export function listenOpenBlockFile(
  bridge: OpenBlockFileBridge | undefined,
  open: (args: SheetArgs['blockPreview']) => void,
): () => void {
  if (!bridge || typeof bridge.subscribe !== 'function') return () => undefined;
  const queue: SheetArgs['blockPreview'][] = [];

  const flush = () => {
    if (queue.length === 0) return;
    if (getSheet() !== null) return;
    const next = queue.shift();
    if (next) open(next);
  };

  const offSheet = subscribeSheet(() => flush());
  const offBridge = bridge.subscribe(
    event => {
      if (event.type !== 'open-block-file') return;
      const args = parseOpenBlockFile(event.payload);
      if (!args) return;
      queue.push(args);
      if (queue.length > MAX_QUEUED_PREVIEWS) queue.shift();
      flush();
    },
    { only: ['open-block-file'] },
  );

  return () => {
    queue.length = 0;
    offBridge();
    offSheet();
  };
}
