import { timing } from '../generated/motion';
import { listen, make } from './dom';

/** The hover delay before a tooltip opens (DESIGN 6.11; the same value the app's Tooltip uses). */
const OPEN_DELAY_MS = 500;

let lastClosedAt = Number.NEGATIVE_INFINITY;

export interface TooltipHandle {
  /** The tooltip body, or null for none. */
  setContent(content: HTMLElement | null): void;
  /** Whether the tooltip is showing (tests and stories). */
  readonly open: boolean;
  show(instant?: boolean): void;
  hide(): void;
  destroy(): void;
}

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

/**
 * A tooltip on `trigger`: it opens after a short hover or at once on keyboard focus, and closes on leave, blur,
 * press or Esc (the core takes Esc first, so a panel never sees it; blur closes it then). Opening inside the grace
 * window after another closed skips the reveal. It floats in a fixed layer, so it never moves layout.
 */
export function attachTooltip(doc: Document, trigger: HTMLElement): TooltipHandle {
  const tip = make(doc, 'span', 'kit-tip');
  tip.setAttribute('role', 'tooltip');
  // The trigger already names its keys (aria-keyshortcuts) and its label; the bubble is for the eye only, so it never
  // doubles the trigger's accessible name.
  tip.setAttribute('aria-hidden', 'true');
  tip.hidden = true;
  let content: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let isOpen = false;

  function cancel(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function place(): void {
    const box = trigger.getBoundingClientRect();
    tip.style.setProperty('--tip-x', `${box.left + box.width / 2}px`);
    tip.style.setProperty('--tip-y', `${box.bottom}px`);
  }

  function show(instant = false): void {
    cancel();
    if (!content || isOpen) return;
    place();
    tip.setAttribute('data-instant', String(instant || now() - lastClosedAt < timing.revealGrace));
    tip.hidden = false;
    trigger.appendChild(tip);
    isOpen = true;
  }

  function hide(): void {
    cancel();
    if (!isOpen) return;
    tip.hidden = true;
    tip.remove();
    isOpen = false;
    lastClosedAt = now();
  }

  const unlisten = [
    listen(trigger, 'pointerenter', () => {
      cancel();
      timer = setTimeout(() => show(), OPEN_DELAY_MS);
    }),
    listen(trigger, 'pointerleave', hide),
    listen(trigger, 'pointerdown', hide),
    listen(trigger, 'focusin', () => show(true)),
    listen(trigger, 'focusout', hide),
    listen<KeyboardEvent>(trigger, 'keydown', event => {
      if (event.key === 'Escape') hide();
    }),
  ];

  return {
    get open() {
      return isOpen;
    },
    setContent(next) {
      content = next;
      while (tip.firstChild) tip.removeChild(tip.firstChild);
      if (next) tip.appendChild(next);
      else hide();
    },
    show,
    hide,
    destroy() {
      hide();
      for (const off of unlisten) off();
    },
  };
}
