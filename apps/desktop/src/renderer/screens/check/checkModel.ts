import type { RecordChange } from '@aplos/contract/panels/protocol';
import {
  correctionLabel,
  suggestedCorrectionFor,
  type CheckCorrection,
  type CheckItem,
} from './ports';

/**
 * Pure synchronous state model for Check my work (DESIGN.md §5 rules 1, 2 and 11).
 * Keys commit to this model synchronously on keydown; the panel proposes the change to the core afterwards.
 * A refusal restores the row to its place with an inline reason and Retry using the same `opId`.
 */

export interface PendingCheckOp {
  readonly opId: string;
  readonly item: CheckItem;
  readonly index: number;
  readonly correction: CheckCorrection;
}

export interface RefusedCheckRow {
  readonly opId: string;
  readonly reason: string;
  readonly correction: CheckCorrection;
}

export interface CheckState {
  readonly items: readonly CheckItem[];
  readonly focusIndex: number;
  readonly pending: ReadonlyMap<string, PendingCheckOp>;
  readonly errors: ReadonlyMap<string, RefusedCheckRow>;
  readonly announcement: string;
}

export interface CheckKeyInput {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly inTextInput?: boolean;
}

export type CheckKeyIntent =
  | { readonly kind: 'next' }
  | { readonly kind: 'prev' }
  | { readonly kind: 'open' }
  | { readonly kind: 'suggested' }
  | { readonly kind: 'showOnHome' }
  | { readonly kind: 'showFull' }
  | { readonly kind: 'looksRight' }
  | { readonly kind: 'forward'; readonly chord: string };

function clampIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  if (index < 0) return 0;
  if (index >= length) return length - 1;
  return index;
}

export function createCheckState(items: readonly CheckItem[]): CheckState {
  return {
    items: [...items],
    focusIndex: items.length > 0 ? 0 : -1,
    pending: new Map(),
    errors: new Map(),
    announcement: '',
  };
}

export function moveFocus(state: CheckState, delta: number): CheckState {
  if (state.items.length === 0) return state;
  const next = clampIndex(state.focusIndex + delta, state.items.length);
  if (next === state.focusIndex) return state;
  return { ...state, focusIndex: next };
}

export function setFocusIndex(state: CheckState, index: number): CheckState {
  const next = clampIndex(index, state.items.length);
  if (next === state.focusIndex) return state;
  return { ...state, focusIndex: next };
}

export function focusedItem(state: CheckState): CheckItem | undefined {
  if (state.focusIndex < 0 || state.focusIndex >= state.items.length) return undefined;
  return state.items[state.focusIndex];
}

function nextRowAnnouncement(items: readonly CheckItem[], nextIndex: number): string {
  const next = items[nextIndex];
  if (!next) return 'Nothing left to check.';
  const sender = next.record.headers.from.name ?? next.record.headers.from.address ?? 'No sender';
  return `Next: ${sender}, ${next.record.headers.subject}.`;
}

/**
 * Optimistically applies a one-key correction to the item at `index`, removes it from the visible list at once,
 * moves focus to the next row in the same event, and records the pending op for confirm/refuse.
 */
export function applyOptimisticCorrection(
  state: CheckState,
  index: number,
  correction: CheckCorrection,
  opId: string,
): { readonly state: CheckState; readonly op?: PendingCheckOp } {
  const item = state.items[index];
  if (!item) return { state };

  const items = state.items.filter((_, i) => i !== index);
  const focusIndex = clampIndex(index, items.length);
  const pending = new Map(state.pending);
  const op: PendingCheckOp = { opId, item, index, correction };
  pending.set(opId, op);

  const errors = new Map(state.errors);
  errors.delete(item.record.conversationId);

  const announcement = `${correctionLabel(correction)}. ${nextRowAnnouncement(items, focusIndex)}`;
  return {
    op,
    state: {
      items,
      focusIndex,
      pending,
      errors,
      announcement,
    },
  };
}

/** Retries a refused row using the exact same `opId` (protocol.ts: replaying it never applies twice). */
export function retryRefusedRow(
  state: CheckState,
  conversationId: string,
): { readonly state: CheckState; readonly op?: PendingCheckOp } {
  const error = state.errors.get(conversationId);
  const index = state.items.findIndex(item => item.record.conversationId === conversationId);
  if (!error || index < 0) return { state };
  return applyOptimisticCorrection(state, index, error.correction, error.opId);
}

/** Settles a confirmed op. */
export function confirmCheckOp(state: CheckState, opId: string): CheckState {
  if (!state.pending.has(opId)) return state;
  const pending = new Map(state.pending);
  pending.delete(opId);
  return { ...state, pending };
}

/**
 * Core refused the proposed change: puts the row back in its original place with its plain reason and Retry
 * (DESIGN.md §5 rule 11, §7.15).
 */
export function refuseCheckOp(state: CheckState, opId: string, reason: string): CheckState {
  const op = state.pending.get(opId);
  if (!op) return state;

  const pending = new Map(state.pending);
  pending.delete(opId);

  const alreadyPresent = state.items.some(
    item => item.record.conversationId === op.item.record.conversationId,
  );
  const items = [...state.items];
  const insertAt = Math.min(op.index, items.length);
  if (!alreadyPresent) {
    items.splice(insertAt, 0, op.item);
  }

  const errors = new Map(state.errors);
  errors.set(op.item.record.conversationId, {
    opId: op.opId,
    reason,
    correction: op.correction,
  });

  const focusIndex = alreadyPresent ? state.focusIndex : clampIndex(insertAt, items.length);

  return {
    items,
    focusIndex,
    pending,
    errors,
    announcement: reason,
  };
}

/** Applies live record changes pushed by the core. */
export function applyRecordChanges(
  state: CheckState,
  changes: readonly RecordChange[],
): CheckState {
  let items = [...state.items];
  let changed = false;

  for (const change of changes) {
    if (change.change === 'removed') {
      const next = items.filter(item => item.record.conversationId !== change.conversationId);
      if (next.length !== items.length) {
        items = next;
        changed = true;
      }
      continue;
    }
    if (change.change === 'moved') {
      const id = change.record.conversationId;
      const idx = items.findIndex(item => item.record.conversationId === id);
      if (idx >= 0) {
        if (change.record.decidedBy === 'you') {
          items.splice(idx, 1);
        } else {
          const existing = items[idx]!;
          items[idx] = { ...existing, record: change.record };
        }
        changed = true;
      }
    }
  }

  if (!changed) return state;
  return {
    ...state,
    items,
    focusIndex: clampIndex(state.focusIndex, items.length),
  };
}

/** Formats a browser key event into the panel protocol's chord syntax for forwarding unbound keys. */
export function formatKeyChord(input: CheckKeyInput): string {
  const mods: string[] = [];
  if (input.metaKey) mods.push('meta');
  if (input.ctrlKey) mods.push('ctrl');
  if (input.altKey) mods.push('alt');
  if (input.shiftKey && input.key.length > 1) mods.push('shift');
  const key = input.key === ' ' ? 'Space' : input.key;
  return [...mods, key].join('+');
}

function isReservedCoreKey(input: CheckKeyInput): boolean {
  const lower = input.key.toLowerCase();
  if (lower === 'escape') return true;
  if (lower === 'k' && (input.metaKey || input.ctrlKey)) return true;
  return false;
}

/**
 * IME-safe key interpreter for Check my work (DESIGN.md §5 rule 16, §8).
 * Never intercepts Esc or ⌘K/Ctrl+K (owned by the core). Unbound keys are returned as `forward` so the core's
 * shortcuts (C, /, ⌃1–8) keep working behind the sandboxed frame.
 */
export function interpretCheckKey(input: CheckKeyInput): CheckKeyIntent | null {
  if (input.isComposing || input.inTextInput) return null;
  if (isReservedCoreKey(input)) return null;

  const hasModifier = Boolean(input.metaKey || input.ctrlKey || input.altKey);
  if (!hasModifier) {
    const lower = input.key.toLowerCase();
    if (lower === 'j' || input.key === 'ArrowDown') return { kind: 'next' };
    if (lower === 'k' || input.key === 'ArrowUp') return { kind: 'prev' };
    if (input.key === 'Enter' || lower === 'o') return { kind: 'open' };
    if (input.key === ' ' || input.key === 'Space') return { kind: 'suggested' };
    if (lower === 'h') return { kind: 'showOnHome' };
    if (lower === 'f') return { kind: 'showFull' };
    if (lower === 'e') return { kind: 'looksRight' };
  }

  if (
    input.key === 'Shift' ||
    input.key === 'Control' ||
    input.key === 'Alt' ||
    input.key === 'Meta' ||
    input.key === 'Tab'
  ) {
    return null;
  }

  return { kind: 'forward', chord: formatKeyChord(input) };
}

/** Resolves a key intent into the concrete correction for the focused item, if any. */
export function correctionForIntent(
  intent: CheckKeyIntent,
  item: CheckItem,
): CheckCorrection | undefined {
  if (intent.kind === 'suggested') return suggestedCorrectionFor(item);
  if (intent.kind === 'showOnHome') {
    return { kind: 'showOnHome', section: 'needsYou', treatment: 'full' };
  }
  if (intent.kind === 'showFull') return { kind: 'showFull', treatment: 'full' };
  if (intent.kind === 'looksRight') return { kind: 'looksRight' };
  return undefined;
}
