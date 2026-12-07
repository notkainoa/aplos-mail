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
  readonly subject: string;
  /** Addresses a send or forward goes to. */
  readonly to: readonly string[];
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

/** Answers the card on top. */
export function answerOwner(yes: boolean): void {
  const [head, ...rest] = queue;
  if (!head) return;
  changed(rest);
  head.resolve(yes);
}

/** Answers no to every card a panel has open (its frame went away). */
export function cancelAsks(panel: string): void {
  const gone = queue.filter(pending => pending.ask.panel === panel);
  if (gone.length === 0) return;
  changed(queue.filter(pending => pending.ask.panel !== panel));
  for (const pending of gone) pending.resolve(false);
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

function quoted(subject: string, fallback: string): string {
  const trimmed = subject.trim();
  return trimmed === '' ? fallback : `“${trimmed}”`;
}

/** "a@x.example, b@x.example and 2 more". */
export function recipients(to: readonly string[]): string {
  const shown = to.slice(0, 3).join(', ');
  return to.length > 3 ? `${shown} and ${to.length - 3} more` : shown;
}

export function panelAskCopy(ask: PanelAsk): PanelAskCopy {
  const tail = "This can't be undone.";
  if (ask.op === 'send') {
    return {
      question: `Send ${quoted(ask.subject, 'this draft')}?`,
      consequence: `${ask.panel} asks to send it to ${recipients(ask.to)}. ${tail}`,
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
