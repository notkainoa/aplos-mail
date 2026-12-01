import type { Density, KitHandle, RowProps } from '@aplos/contract/panels/kit';
import { clear, listen, make, setAttr } from './dom';

/** What a list (or a test) tells a row beyond its props: its density and whether a list draws its cursor. */
export interface RowFrame {
  readonly density?: Density;
  readonly inList?: boolean;
}

export const RETRY_LABEL = 'Retry';

function cell(doc: Document, className: string, text: string): HTMLElement {
  const span = make(doc, 'span', className);
  span.textContent = text;
  return span;
}

function renderLine(doc: Document, props: RowProps): HTMLElement {
  const line = make(doc, 'span', 'kit-row__line');
  if (props.error) {
    line.appendChild(cell(doc, 'kit-row__reason', props.error.reason));
    // Not a <button>: a row is an option, and an option holds no control. A pointer presses it here; a key
    // retries through the panel's own binding, and a screen reader hears "Retry" in the row's name.
    const retry = make(doc, 'span', 'kit-row__retry');
    retry.textContent = RETRY_LABEL;
    retry.setAttribute('data-kit-retry', 'true');
    line.appendChild(retry);
    return line;
  }
  if (props.secondary) line.appendChild(cell(doc, 'kit-row__secondary', props.secondary));
  if (props.muted) line.appendChild(cell(doc, 'kit-row__muted', props.muted));
  return line;
}

/** Writes a row's props into `element`; a list reuses one element per slot, so this is the whole render. */
export function renderRow(
  doc: Document,
  element: HTMLElement,
  props: RowProps,
  frame: RowFrame = {},
): void {
  clear(element);
  element.className = 'kit-row';
  element.id = props.id;
  element.setAttribute('role', 'option');
  element.setAttribute('data-density', frame.density ?? 'comfortable');
  element.setAttribute('aria-selected', String(props.focused === true));
  setAttr(element, 'data-cursor', props.focused === true);
  setAttr(element, 'data-in-list', frame.inList === true);
  setAttr(element, 'data-unread', props.unread === true);
  setAttr(element, 'data-state', props.error ? 'refused' : undefined);
  element.appendChild(cell(doc, 'kit-row__primary', props.primary));
  element.appendChild(renderLine(doc, props));
  element.appendChild(cell(doc, 'kit-row__meta', props.meta ?? ''));
}

/** Routes a click inside a row: Retry on a refused row retries, anywhere else opens. */
export function pressRow(props: RowProps, target: EventTarget | null): void {
  const node = target as { getAttribute?: (name: string) => string | null } | null;
  if (props.error && node?.getAttribute?.('data-kit-retry') === 'true') {
    props.error.onRetry();
    return;
  }
  props.onOpen?.();
}

/**
 * One fixed-height row (DESIGN 6.3): the primary text, one calm line of secondary then muted text, and the meta at
 * the end. Unread reads in weight, never a dot. A refused write replaces the line with the plain reason and Retry.
 */
export function createRow(
  doc: Document,
  initial: RowProps,
  frame: RowFrame = {},
): KitHandle<RowProps> {
  let props = initial;
  const element = make(doc, 'div', 'kit-row');
  const unlisten = listen<MouseEvent>(element, 'click', event => pressRow(props, event.target));
  renderRow(doc, element, props, frame);
  return {
    element,
    update(next) {
      props = { ...props, ...next };
      renderRow(doc, element, props, frame);
    },
    destroy() {
      unlisten();
      element.remove();
    },
  };
}
