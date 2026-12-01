// A small DOM for the kit's unit tests: just the parts the kit touches (no layout). It is not a browser; the story
// page and the visual spec check the kit in real Chromium.

type Listener = (event: FakeEvent) => void;

export interface FakeEvent {
  readonly type: string;
  target: FakeNode | null;
  defaultPrevented: boolean;
  readonly key?: string;
  preventDefault(): void;
}

export function fakeEvent(type: string, init: { key?: string } = {}): FakeEvent {
  return {
    type,
    target: null,
    defaultPrevented: false,
    key: init.key,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
  getPropertyValue(name: string): string {
    return this.props.get(name) ?? '';
  }
  removeProperty(name: string): void {
    this.props.delete(name);
  }
  get length(): number {
    return this.props.size;
  }
}

export class FakeNode {
  parentNode: FakeElement | null = null;
  readonly childNodes: FakeNode[] = [];
  constructor(
    readonly ownerDocument: FakeDocument,
    public nodeValue: string | null = null,
  ) {}
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get textContent(): string {
    return this.nodeValue ?? this.childNodes.map(child => child.textContent).join('');
  }
  set textContent(text: string) {
    for (const child of [...this.childNodes]) child.remove();
    if (text) (this as unknown as FakeElement).appendChild(this.ownerDocument.createTextNode(text));
  }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
}

export class FakeElement extends FakeNode {
  readonly style = new FakeStyle();
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Set<Listener>>();
  id = '';
  className = '';
  hidden = false;
  tabIndex = -1;
  type = '';
  disabled = false;
  scrollTop = 0;
  clientHeight = 0;
  constructor(
    ownerDocument: FakeDocument,
    readonly tagName: string,
  ) {
    super(ownerDocument);
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  appendChild<N extends FakeNode>(node: N): N {
    node.remove();
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  insertBefore<N extends FakeNode>(node: N, ref: FakeNode | null): N {
    if (ref === null) return this.appendChild(node);
    node.remove();
    node.parentNode = this;
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, node);
    return node;
  }
  append(...nodes: FakeNode[]): void {
    for (const node of nodes) this.appendChild(node);
  }
  removeChild(node: FakeNode): FakeNode {
    const index = this.childNodes.indexOf(node);
    if (index >= 0) this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement);
  }
  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
  listenerCount(): number {
    return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0);
  }
  /** Bubbles to the ancestors, as a real click does. */
  dispatchEvent(event: FakeEvent): boolean {
    event.target ??= this;
    this.deliver(event);
    for (let node = this.parentNode; node; node = node.parentNode) node.deliver(event);
    return !event.defaultPrevented;
  }
  private deliver(event: FakeEvent): void {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }
  click(): void {
    if (this.tagName === 'button' && this.disabled) return;
    this.dispatchEvent(fakeEvent('click'));
  }
  getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
    bottom: number;
  } {
    return { left: 0, top: 0, width: 0, height: 0, bottom: 0 };
  }
}

export class FakeDocument {
  readonly documentElement: FakeElement = new FakeElement(this, 'html');
  readonly defaultView = null;
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }
  createTextNode(text: string): FakeNode {
    return new FakeNode(this, text);
  }
}

export function fakeDocument(): { doc: Document; fake: FakeDocument } {
  const fake = new FakeDocument();
  return { doc: fake as unknown as Document, fake };
}

export function asFake(element: HTMLElement): FakeElement {
  return element as unknown as FakeElement;
}

/** Every element under `root` (itself included) whose class list has `className`. */
export function findAll(root: HTMLElement | FakeElement, className: string): FakeElement[] {
  const start = root as unknown as FakeElement;
  const found: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    if (node.className.split(' ').includes(className)) found.push(node);
    for (const child of node.children) walk(child);
  };
  walk(start);
  return found;
}

export function find(root: HTMLElement | FakeElement, className: string): FakeElement {
  const [first] = findAll(root, className);
  if (!first) throw new Error(`no .${className}`);
  return first;
}
