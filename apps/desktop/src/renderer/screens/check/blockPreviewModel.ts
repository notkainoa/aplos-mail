import type { BlockPreview } from './ports';

/**
 * Pure state machine for Block preview on open (RETHINK.md Part 3 items 20 and 33).
 * Shows the plain-words preview of a new or changed block file with Keep and Undo before it applies.
 * If applying fails, returns to `refused` with the same `pendingOpId` so Retry never applies twice.
 */

export type BlockPreviewStatus = 'ready' | 'applying' | 'kept' | 'undone' | 'refused' | 'invalid';

export interface BlockPreviewState {
  readonly preview: BlockPreview;
  readonly status: BlockPreviewStatus;
  readonly pendingOpId?: string;
  readonly errorReason?: string;
  readonly announcement: string;
}

export interface PreviewKeyInput {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
}

export type PreviewKeyIntent = 'keep' | 'undo';

export function createBlockPreviewState(preview: BlockPreview): BlockPreviewState {
  if (preview.invalidReason) {
    return {
      preview,
      status: 'invalid',
      errorReason: preview.invalidReason,
      announcement: preview.invalidReason,
    };
  }
  return {
    preview,
    status: 'ready',
    announcement: '',
  };
}

/** Begins applying the block. Reuses `pendingOpId` when retrying a refused keep. */
export function startKeepBlock(
  state: BlockPreviewState,
  newOpId: string,
): { readonly state: BlockPreviewState; readonly opId?: string } {
  if (state.status !== 'ready' && state.status !== 'refused') {
    return { state };
  }
  const opId = state.pendingOpId ?? newOpId;
  const isShared = state.preview.change === 'shared';
  return {
    opId,
    state: {
      ...state,
      status: 'applying',
      pendingOpId: opId,
      errorReason: undefined,
      announcement: isShared ? 'Adding block.' : 'Applying block.',
    },
  };
}

export function confirmKeepBlock(state: BlockPreviewState): BlockPreviewState {
  if (state.status !== 'applying') return state;
  const isShared = state.preview.change === 'shared';
  return {
    ...state,
    status: 'kept',
    pendingOpId: undefined,
    errorReason: undefined,
    announcement: isShared ? 'Block added.' : 'Block kept.',
  };
}

export function refuseKeepBlock(state: BlockPreviewState, reason: string): BlockPreviewState {
  if (state.status !== 'applying') return state;
  return {
    ...state,
    status: 'refused',
    errorReason: reason,
    announcement: reason,
  };
}

export function markBlockUndone(state: BlockPreviewState): BlockPreviewState {
  if (state.status === 'undone' || state.status === 'kept' || state.status === 'applying') {
    return state;
  }
  const isShared = state.preview.change === 'shared';
  return {
    ...state,
    status: 'undone',
    pendingOpId: undefined,
    errorReason: undefined,
    announcement: isShared ? 'Canceled. Nothing was added.' : 'Block undone. Nothing changed.',
  };
}

/** IME-safe keyboard intent for Block preview on open. Never binds Esc or ⌘K (core owns them). */
export function interpretPreviewKey(input: PreviewKeyInput): PreviewKeyIntent | null {
  if (input.isComposing) return null;
  if (input.metaKey || input.ctrlKey || input.altKey) return null;
  const lower = input.key.toLowerCase();
  if (lower === 'escape') return null;
  if (input.key === 'Enter') return 'keep';
  if (lower === 'u' || lower === 'z') return 'undo';
  return null;
}
