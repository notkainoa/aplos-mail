import {
  PAPER_COLOR_TOKENS,
  type ButtonProps,
  type KitHandle,
  type KeyHintProps,
  type ListProps,
  type PaperKit,
  type PaperColorToken,
  type RowProps,
  type ThemeTokens,
} from '@aplos/contract/panels/kit';
import {
  CoreToPanel,
  PANEL_PROTOCOL_VERSION,
  PanelToCore,
  type PanelAction,
  type PanelRecord,
  type PanelTheme,
} from '@aplos/contract/panels/protocol';
import { CHECK_PANEL_MANIFEST } from './manifest';
import type {
  BlockPreview,
  BlockPreviewPort,
  CheckActionResult,
  CheckCorrection,
  CheckItem,
  CheckPort,
} from './ports';
import type { PanelTransport } from './protocolAdapter';

/**
 * Fake panel host, fake PaperKit, and fake engine ports for Track S8 tests and preview stories.
 * Replaced by the real panel host and Paper kit once those tracks land on `next`.
 * All sample mail uses reserved `.example` and `.test` domains only.
 */

const BASE_TIME = Date.UTC(2026, 10, 30, 17, 30, 0);
const HOUR = 60 * 60 * 1000;

export function createSampleCheckItems(): readonly CheckItem[] {
  const records: readonly CheckItem[] = [
    {
      kind: 'hidden',
      sectionTitle: 'Everything else',
      record: {
        conversationId: 'conv-check-1',
        accountId: 'acct-demo',
        decidedFrom: 'msg-check-1',
        job: 'other',
        kind: 'promo',
        section: 'everythingElse',
        treatment: 'hidden',
        why: 'Sent from a marketing address with a list-unsubscribe header.',
        confidence: 0.78,
        sure: false,
        decidedBy: 'decisions',
        model: 'llama-decisions',
        decidedAt: BASE_TIME - HOUR,
        headers: {
          from: { name: 'Northwind Outfitters', address: 'deals@shop.example' },
          subject: 'Your member credit expires Friday',
          date: BASE_TIME - HOUR,
          unread: true,
          messageCount: 1,
        },
      },
    },
    {
      kind: 'shortened',
      sectionTitle: 'Updates',
      record: {
        conversationId: 'conv-check-2',
        accountId: 'acct-demo',
        decidedFrom: 'msg-check-2',
        job: 'update',
        kind: 'shipping',
        section: 'updates',
        treatment: 'brief',
        short: 'Arriving Thursday via Pacific Parcel, tracking 1Z999AA10123456784.',
        facts: [
          { name: 'arrival date', value: 'Thursday' },
          { name: 'carrier', value: 'Pacific Parcel' },
          { name: 'tracking number', value: '1Z999AA10123456784' },
        ],
        why: 'Matched your shipping treatment; shown as a brief.',
        confidence: 0.91,
        sure: true,
        decidedBy: 'decisions',
        model: 'llama-decisions',
        decidedAt: BASE_TIME - 3 * HOUR,
        headers: {
          from: { name: 'Harbor Supply', address: 'orders@harbor.example' },
          subject: 'Order 4821 is on the way',
          date: BASE_TIME - 3 * HOUR,
          unread: false,
          messageCount: 2,
        },
      },
    },
    {
      kind: 'hidden',
      sectionTitle: 'Receipts and records',
      record: {
        conversationId: 'conv-check-3',
        accountId: 'acct-demo',
        decidedFrom: 'msg-check-3',
        job: 'record',
        kind: 'receipt',
        section: 'records',
        treatment: 'hidden',
        why: 'Plain facts: it is a record to keep.',
        sure: true,
        decidedBy: 'facts',
        decidedAt: BASE_TIME - 6 * HOUR,
        headers: {
          from: { name: 'Cedar City Water', address: 'billing@cedar-water.test' },
          subject: 'Statement ready for November — $64.20 paid',
          date: BASE_TIME - 6 * HOUR,
          unread: false,
          messageCount: 1,
        },
      },
    },
    {
      kind: 'shortened',
      sectionTitle: 'Updates',
      record: {
        conversationId: 'conv-check-4',
        accountId: 'acct-demo',
        decidedFrom: 'msg-check-4',
        job: 'update',
        section: 'updates',
        treatment: 'line',
        short: 'Jordan moved Thursday design review to 3:00 PM in Room B.',
        why: 'Short update from a teammate; shown as one line.',
        confidence: 0.84,
        sure: false,
        decidedBy: 'thinking',
        model: 'llama-thinking',
        decidedAt: BASE_TIME - 9 * HOUR,
        headers: {
          from: { name: 'Jordan Park', address: 'jordan@studio.example' },
          subject: 'Thursday design review time change',
          date: BASE_TIME - 9 * HOUR,
          unread: true,
          messageCount: 3,
        },
      },
    },
    {
      kind: 'unsure',
      sectionTitle: 'New people',
      record: {
        conversationId: 'conv-check-5',
        accountId: 'acct-demo',
        decidedFrom: 'msg-check-5',
        job: 'newPerson',
        section: 'newPeople',
        treatment: 'full',
        why: 'Could be a personal note or outreach; kept visible so you can decide.',
        confidence: 0.56,
        sure: false,
        decidedBy: 'thinking',
        model: 'llama-thinking',
        decidedAt: BASE_TIME - 18 * HOUR,
        headers: {
          from: { name: 'Elena Morales', address: 'elena@oakwood.example' },
          subject: 'Question about your talk on local-first mail',
          date: BASE_TIME - 18 * HOUR,
          unread: true,
          messageCount: 1,
        },
      },
    },
  ];
  return records;
}

export function createSampleBlockPreviews(): Readonly<Record<string, BlockPreview>> {
  return {
    ruleNew: {
      id: 'block-shop-archive',
      fileName: 'rules/shop-archive.json',
      blockKind: 'rule',
      change: 'new',
      summary: 'Archives mail from shop.example',
      details: [],
      affectedNow: 12,
      speed: 'immediate',
      samples: [
        {
          conversationId: 'conv-sample-1',
          sender: 'Northwind Outfitters',
          subject: 'Your member credit expires Friday',
          dateLabel: '1h',
        },
        {
          conversationId: 'conv-sample-2',
          sender: 'Northwind Outfitters',
          subject: 'Autumn jacket restock',
          dateLabel: 'Yesterday',
        },
        {
          conversationId: 'conv-sample-3',
          sender: 'Northwind Outfitters',
          subject: 'Weekend shipping notice',
          dateLabel: 'Nov 26',
        },
      ],
    },
    sharedRule: {
      id: 'block-shared-shop-archive',
      fileName: 'shop-archive.json',
      blockKind: 'rule',
      change: 'shared',
      summary: 'Archives mail from shop.example',
      details: [],
      affectedNow: 12,
      speed: 'immediate',
      samples: [
        {
          conversationId: 'conv-sample-1',
          sender: 'Northwind Outfitters',
          subject: 'Your member credit expires Friday',
          dateLabel: '1h',
        },
        {
          conversationId: 'conv-sample-2',
          sender: 'Northwind Outfitters',
          subject: 'Autumn jacket restock',
          dateLabel: 'Yesterday',
        },
      ],
    },
    sharedKeys: {
      id: 'block-shared-keys',
      fileName: 'fast-triage.json',
      blockKind: 'keys',
      change: 'shared',
      summary: 'Keys "fast-triage": Done: E in home; Later: L in home',
      details: ['Done: E in home', 'Later: L in home'],
      speed: 'none',
    },
    sectionChanged: {
      id: 'block-soccer-section',
      fileName: 'sections/soccer.json',
      blockKind: 'section',
      change: 'changed',
      summary: 'Section "Soccer": shows mail about "my kid\'s soccer team"',
      details: [],
      affectedNow: 4,
      speed: 'batched',
      samples: [
        {
          conversationId: 'conv-sample-4',
          sender: 'Coach Sam Rivera',
          subject: 'Saturday match moved to West Field',
          dateLabel: '3h',
        },
        {
          conversationId: 'conv-sample-5',
          sender: 'Oak Park League',
          subject: 'Snack roster for December',
          dateLabel: 'Nov 28',
        },
      ],
    },
    panelNew: {
      id: 'block-soccer-panel',
      fileName: 'panels/soccer-board.json',
      blockKind: 'panel',
      change: 'shared',
      summary: 'A panel that wants: the Soccer section, record only',
      details: [],
      speed: 'none',
      permissions: [
        'Mail: Soccer section only',
        'Depth: record only (no email text)',
        'Actions: undoable only',
      ],
    },
    invalidTheme: {
      id: 'block-bad-theme',
      fileName: 'themes/low-contrast.json',
      blockKind: 'theme',
      change: 'new',
      summary: 'Theme "low-contrast": changes 1 night color (--ink)',
      details: ['Night --ink: low contrast against --canvas (2.9:1)'],
      speed: 'none',
      invalidReason:
        'Text contrast on --canvas in night mode is 2.9:1; Paper requires at least 4.5:1.',
    },
  };
}

export interface FakeCheckPortOptions {
  readonly items?: readonly CheckItem[];
  readonly failNextOp?: string;
}

export interface FakeCheckPort extends CheckPort {
  readonly applied: Array<{ opId: string; conversationId: string; correction: CheckCorrection }>;
  readonly opened: string[];
  failNext(reason: string): void;
}

export function createFakeCheckPort(options: FakeCheckPortOptions = {}): FakeCheckPort {
  const items = [...(options.items ?? createSampleCheckItems())];
  let failReason = options.failNextOp;
  const applied: Array<{ opId: string; conversationId: string; correction: CheckCorrection }> = [];
  const opened: string[] = [];

  return {
    applied,
    opened,
    failNext(reason: string) {
      failReason = reason;
    },
    async listRecent() {
      return [...items];
    },
    async applyCorrection(opId, conversationId, correction): Promise<CheckActionResult> {
      if (failReason) {
        const reason = failReason;
        failReason = undefined;
        return { ok: false, reason };
      }
      applied.push({ opId, conversationId, correction });
      return { ok: true };
    },
    openConversation(conversationId) {
      opened.push(conversationId);
    },
  };
}

export interface FakeBlockPreviewPort extends BlockPreviewPort {
  readonly kept: Array<{ blockId: string; opId: string }>;
  readonly undone: string[];
  readonly added: Array<{ blockId: string; opId: string }>;
  readonly canceled: string[];
  failNextKeep(reason: string): void;
}

export function createFakeBlockPreviewPort(
  previews: Readonly<Record<string, BlockPreview>> = createSampleBlockPreviews(),
): FakeBlockPreviewPort {
  let failReason: string | undefined;
  const kept: Array<{ blockId: string; opId: string }> = [];
  const undone: string[] = [];
  const added: Array<{ blockId: string; opId: string }> = [];
  const canceled: string[] = [];

  return {
    kept,
    undone,
    added,
    canceled,
    failNextKeep(reason: string) {
      failReason = reason;
    },
    async preview(blockId) {
      const found = Object.values(previews).find(p => p.id === blockId);
      if (!found) throw new Error(`Unknown block ${blockId}`);
      return found;
    },
    async keep(blockId, opId): Promise<CheckActionResult> {
      if (failReason) {
        const reason = failReason;
        failReason = undefined;
        return { ok: false, reason };
      }
      kept.push({ blockId, opId });
      return { ok: true };
    },
    async undo(blockId): Promise<CheckActionResult> {
      undone.push(blockId);
      return { ok: true };
    },
    async add(blockId, opId): Promise<CheckActionResult> {
      if (failReason) {
        const reason = failReason;
        failReason = undefined;
        return { ok: false, reason };
      }
      added.push({ blockId, opId });
      return { ok: true };
    },
    async cancel(blockId): Promise<CheckActionResult> {
      canceled.push(blockId);
      return { ok: true };
    },
  };
}

export interface FakePanelHost {
  readonly transport: PanelTransport;
  readonly received: PanelToCore[];
  readonly proposals: Array<{ id: string; action: PanelAction }>;
  readonly forwardedKeys: string[];
  readonly opened: string[];
  refuseNext(reason: string): void;
  pushToPanel(message: CoreToPanel): void;
}

function defaultThemeColors(): Readonly<Record<PaperColorToken, string>> {
  const colors = {} as Record<PaperColorToken, string>;
  for (const token of PAPER_COLOR_TOKENS) {
    colors[token] = `var(${token})`;
  }
  return colors;
}

/**
 * In-memory fake of the core side of `@aplos/contract/panels/protocol` for unit and integration tests.
 * Responds to `hello` with `init`, answers `readSection` with the seeded records, and confirms or refuses `propose`.
 */
export function createFakePanelHost(
  recordsBySection: Readonly<Record<string, readonly PanelRecord[]>> = {},
): FakePanelHost {
  const listeners = new Set<(message: CoreToPanel) => void>();
  const received: PanelToCore[] = [];
  const proposals: Array<{ id: string; action: PanelAction }> = [];
  const forwardedKeys: string[] = [];
  const opened: string[] = [];
  let refuseReason: string | undefined;

  const emit = (message: CoreToPanel) => {
    const validated = CoreToPanel.parse(message);
    for (const listener of listeners) {
      listener(validated);
    }
  };

  const theme: PanelTheme = {
    scheme: 'light',
    colors: defaultThemeColors(),
  };

  const transport: PanelTransport = {
    send(raw) {
      const message = PanelToCore.parse(raw);
      received.push(message);
      if (message.type === 'hello') {
        emit({
          v: PANEL_PROTOCOL_VERSION,
          type: 'init',
          grant: {
            mail: CHECK_PANEL_MANIFEST.mail,
            depth: CHECK_PANEL_MANIFEST.depth,
            irreversible: [...CHECK_PANEL_MANIFEST.irreversible],
          },
          keys: {
            bindings: CHECK_PANEL_MANIFEST.commands.flatMap(cmd =>
              (cmd.keys ?? []).map(chord => ({
                context: cmd.contexts?.[0] ?? 'list',
                chord,
                command: `${CHECK_PANEL_MANIFEST.name}.${cmd.id}`,
              })),
            ),
          },
          theme,
          density: 'comfortable',
        });
        return;
      }
      if (message.type === 'readSection') {
        const records = recordsBySection[message.section];
        if (!records) {
          emit({
            v: PANEL_PROTOCOL_VERSION,
            type: 'readRefused',
            req: message.req,
            reason: `Section ${message.section} is not available.`,
          });
          return;
        }
        emit({
          v: PANEL_PROTOCOL_VERSION,
          type: 'section',
          req: message.req,
          section: message.section,
          records: records.slice(0, message.limit),
        });
        return;
      }
      if (message.type === 'propose') {
        proposals.push({ id: message.id, action: message.action });
        if (refuseReason) {
          const reason = refuseReason;
          refuseReason = undefined;
          emit({
            v: PANEL_PROTOCOL_VERSION,
            type: 'refused',
            id: message.id,
            reason,
          });
          return;
        }
        emit({
          v: PANEL_PROTOCOL_VERSION,
          type: 'confirmed',
          id: message.id,
        });
        return;
      }
      if (message.type === 'open') {
        opened.push(message.conversationId);
        return;
      }
      if (message.type === 'key') {
        forwardedKeys.push(message.chord);
      }
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    transport,
    received,
    proposals,
    forwardedKeys,
    opened,
    refuseNext(reason) {
      refuseReason = reason;
    },
    pushToPanel(message) {
      emit(message);
    },
  };
}

/**
 * Minimal DOM-compatible fake implementation of `PaperKit` (`@aplos/contract/panels/kit`) for tests until the real
 * Paper kit track lands on `next`. Works in any environment with a `document` factory (or browser DOM).
 */
export interface MinimalElement {
  readonly tagName: string;
  textContent: string;
  readonly attributes: Map<string, string>;
  readonly styleProps: Map<string, string>;
  readonly children: MinimalElement[];
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  appendChild(child: MinimalElement): void;
  clearChildren(): void;
}

export function createMinimalElement(tagName: string): MinimalElement {
  const attributes = new Map<string, string>();
  const styleProps = new Map<string, string>();
  const children: MinimalElement[] = [];
  return {
    tagName: tagName.toUpperCase(),
    textContent: '',
    attributes,
    styleProps,
    children,
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    appendChild(child) {
      children.push(child);
    },
    clearChildren() {
      children.length = 0;
    },
  };
}

/** Creates a fake `PaperKit` conforming to `@aplos/contract/panels/kit` for headless unit tests. */
export function createFakePaperKit(): PaperKit {
  const makeEl = (tag: string) => {
    const el = createMinimalElement(tag);
    return Object.assign(el, {
      style: {
        setProperty(name: string, value: string) {
          el.styleProps.set(name, value);
        },
      },
    }) as unknown as HTMLElement;
  };

  const renderRow = (el: HTMLElement, props: RowProps) => {
    const node = el as unknown as MinimalElement;
    node.setAttribute('data-row-id', props.id);
    node.setAttribute('data-focused', props.focused ? 'true' : 'false');
    node.setAttribute('data-unread', props.unread ? 'true' : 'false');
    node.textContent = [
      props.primary,
      props.secondary,
      props.muted,
      props.meta,
      props.error?.reason,
    ]
      .filter(Boolean)
      .join(' · ');
  };

  return {
    row(initial: RowProps): KitHandle<RowProps> {
      let current = initial;
      const element = makeEl('div');
      renderRow(element, current);
      return {
        element,
        update(patch) {
          current = { ...current, ...patch };
          renderRow(element, current);
        },
        destroy() {
          (element as unknown as MinimalElement).clearChildren();
        },
      };
    },
    list<T>(initial: ListProps<T>): KitHandle<ListProps<T>> {
      let current = initial;
      const element = makeEl('div');
      const sync = () => {
        const node = element as unknown as MinimalElement;
        node.clearChildren();
        node.setAttribute('data-density', current.density);
        node.setAttribute('data-focus-index', String(current.focusIndex));
        if (current.label) node.setAttribute('data-label', current.label);
        for (const item of current.items) {
          const rowEl = makeEl('div');
          renderRow(rowEl, current.row(item));
          node.appendChild(rowEl as unknown as MinimalElement);
        }
      };
      sync();
      return {
        element,
        update(patch) {
          current = { ...current, ...patch };
          sync();
        },
        destroy() {
          (element as unknown as MinimalElement).clearChildren();
        },
      };
    },
    button(initial: ButtonProps): KitHandle<ButtonProps> {
      let current = initial;
      const element = makeEl('button');
      const sync = () => {
        const node = element as unknown as MinimalElement;
        node.textContent = current.label;
        node.setAttribute('data-variant', current.variant ?? 'plain');
        if (current.disabled) node.setAttribute('disabled', 'true');
        else node.removeAttribute('disabled');
      };
      sync();
      return {
        element,
        update(patch) {
          current = { ...current, ...patch };
          sync();
        },
        destroy() {
          (element as unknown as MinimalElement).textContent = '';
        },
      };
    },
    keyHint(initial: KeyHintProps): KitHandle<KeyHintProps> {
      let current = initial;
      const element = makeEl('kbd');
      const sync = () => {
        const node = element as unknown as MinimalElement;
        node.textContent = current.keys.join(' ');
        if (current.label) node.setAttribute('aria-label', current.label);
      };
      sync();
      return {
        element,
        update(patch) {
          current = { ...current, ...patch };
          sync();
        },
        destroy() {
          (element as unknown as MinimalElement).textContent = '';
        },
      };
    },
    applyTheme(theme: ThemeTokens, root?: HTMLElement) {
      const target = root ?? makeEl('div');
      for (const token of PAPER_COLOR_TOKENS) {
        target.style.setProperty(token, theme.colors[token]);
      }
      target.setAttribute('data-theme', theme.scheme === 'night' ? 'dark' : 'light');
    },
  };
}
