/**
 * The core's own question before a panel's send, forward or delete forever (RETHINK Part 3 item 14): one card at a
 * time, drawn by the shell above the panel's frame. Nothing is performed until you answer yes; No, Esc or the panel
 * going away answers no.
 */
import { useSyncExternalStore } from 'react';

export type PanelAskOp = 'send' | 'forward' | 'deleteForever';

/** What the card names: which panel asks, what it acts on and who it goes to. */
export interface PanelAsk {
  readonly op: PanelAskOp;
  /** The panel's title. */
  readonly panel: string;
  /** The panel's unique manifest name, used to cancel only that panel's cards. */
  readonly panelId?: string;
  readonly subject: string;
  /** Every address a send or forward goes to (To, Cc and Bcc). */
  readonly to: readonly string[];
  /** Every attachment name on a send, when the draft has attachments. */
  readonly attachments?: readonly string[];
}

interface Pending {
  readonly id: number;
  readonly ask: PanelAsk;
  readonly resolve: (yes: boolean) => void;
}

/** The open card's copy. */
export interface PanelAskCopy {
  readonly question: string;
  readonly consequence: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly destructive: boolean;
}

let queue: readonly Pending[] = [];
let minted = 0;
const listeners = new Set<() => void>();

function changed(next: readonly Pending[]): void {
  queue = next;
  for (const listener of listeners) listener();
}

/** Shows the card and resolves with your answer. */
export function askOwner(ask: PanelAsk): Promise<boolean> {
  return new Promise(resolve => {
    minted += 1;
    changed([...queue, { id: minted, ask, resolve }]);
  });
}

/** Answers the card on top; when `expectedId` is given, only that card is answered. */
export function answerOwner(yes: boolean, expectedId?: number): void {
  const [head, ...rest] = queue;
  if (!head) return;
  if (expectedId !== undefined && head.id !== expectedId) return;
  changed(rest);
  head.resolve(yes);
}

/** Answers no to every card a panel has open (its frame went away). */
export function cancelAsks(panel: string): void {
  const matches = (pending: Pending) =>
    pending.ask.panelId !== undefined ? pending.ask.panelId === panel : pending.ask.panel === panel;
  const gone = queue.filter(matches);
  if (gone.length === 0) return;
  changed(queue.filter(pending => !matches(pending)));
  for (const pending of gone) pending.resolve(false);
}

/** Whether any confirmation card is currently open above the panel frame. */
export function hasPendingAsk(): boolean {
  return queue.length > 0;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function current(): Pending | undefined {
  return queue[0];
}

/** The card on top, if any. */
export function usePanelAsk(): { readonly id: number; readonly ask: PanelAsk } | undefined {
  return useSyncExternalStore(subscribe, current, current);
}

const SUBJECT_SHOWN = 80;
const RECIPIENTS_SHOWN = 600;
const ATTACHMENT_NAME_SHOWN = 60;
const ATTACHMENTS_SHOWN = 300;
const MAX_ATTACHMENTS_SHOWN = 10;

function quoted(subject: string, fallback: string): string {
  const trimmed = subject.trim();
  if (trimmed === '') return fallback;
  const shown =
    trimmed.length > SUBJECT_SHOWN ? `${trimmed.slice(0, SUBJECT_SHOWN - 1)}…` : trimmed;
  return `“${shown}”`;
}

/** Whether every recipient fits on the card with its buttons still on screen. */
export function recipientsFit(to: readonly string[]): boolean {
  return recipients(to).length <= RECIPIENTS_SHOWN;
}

/** Every recipient, never "and 2 more": you approve exactly who gets it. */
export function recipients(to: readonly string[]): string {
  return to.join(', ');
}

function attachmentName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '') return '(unnamed)';
  return trimmed.length > ATTACHMENT_NAME_SHOWN
    ? `${trimmed.slice(0, ATTACHMENT_NAME_SHOWN - 1)}…`
    : trimmed;
}

/** Whether every attachment fits on the card with its buttons still on screen. */
export function attachmentsFit(attachments: readonly string[] | undefined): boolean {
  if (!attachments || attachments.length === 0) return true;
  if (attachments.length > MAX_ATTACHMENTS_SHOWN) return false;
  return attachments.map(attachmentName).join(', ').length <= ATTACHMENTS_SHOWN;
}

function attachmentClause(attachments: readonly string[] | undefined): string {
  if (!attachments || attachments.length === 0) return '';
  const formatted = attachments.map(attachmentName);
  const kept: string[] = [];
  let chars = 0;
  for (const name of formatted) {
    if (kept.length >= MAX_ATTACHMENTS_SHOWN) break;
    const next = chars === 0 ? name.length : chars + 2 + name.length;
    if (kept.length > 0 && next > ATTACHMENTS_SHOWN) break;
    kept.push(name);
    chars = next;
  }
  const omitted = attachments.length - kept.length;
  const shown = omitted > 0 ? `${kept.join(', ')} and ${omitted} more` : kept.join(', ');
  return ` With ${attachments.length === 1 ? 'attachment' : `${attachments.length} attachments`}: ${shown}.`;
}

export function panelAskCopy(ask: PanelAsk): PanelAskCopy {
  const tail = "This can't be undone.";
  if (ask.op === 'send') {
    const files = attachmentClause(ask.attachments);
    return {
      question: `Send ${quoted(ask.subject, 'this draft')}?`,
      consequence: `${ask.panel} asks to send it to ${recipients(ask.to)}.${files} ${tail}`,
      confirmLabel: 'Send',
      cancelLabel: "Don't send",
      destructive: false,
    };
  }
  if (ask.op === 'forward') {
    return {
      question: `Forward ${quoted(ask.subject, 'this conversation')}?`,
      consequence: `${ask.panel} asks to forward it to ${recipients(ask.to)}. ${tail}`,
      confirmLabel: 'Forward',
      cancelLabel: "Don't forward",
      destructive: false,
    };
  }
  return {
    question: `Delete ${quoted(ask.subject, 'this conversation')} forever?`,
    consequence: `${ask.panel} asks to delete it. ${tail}`,
    confirmLabel: 'Delete forever',
    cancelLabel: 'Keep it',
    destructive: true,
  };
}

/** Tests: drops every open card without answering. */
export function resetAsksForTest(): void {
  changed([]);
}
