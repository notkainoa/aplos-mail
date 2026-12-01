/** The small DOM vocabulary the kit uses, so every part builds elements the same way and a test can supply its own. */
export function make<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  element.className = className;
  return element;
}

export function setText(element: HTMLElement, text: string): void {
  element.textContent = text;
}

/** Sets or clears an attribute; `false`, `undefined` and `null` clear it. */
export function setAttr(
  element: HTMLElement,
  name: string,
  value: string | boolean | undefined | null,
): void {
  if (value === false || value === undefined || value === null) {
    element.removeAttribute(name);
    return;
  }
  element.setAttribute(name, value === true ? 'true' : value);
}

export function clear(element: HTMLElement): void {
  while (element.firstChild) element.removeChild(element.firstChild);
}

/** A listener the caller can remove in one call, so destroy() never leaks a handler. */
export function listen<E extends Event>(
  target: EventTarget,
  type: string,
  handler: (event: E) => void,
): () => void {
  const listener = handler as EventListener;
  target.addEventListener(type, listener);
  return () => target.removeEventListener(type, listener);
}
