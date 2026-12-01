/** Made-up records for the reader panel's tests and previews (reserved .example domains only). */
import type { PanelRecord } from '@aplos/contract/panels/protocol';

const AT = Date.UTC(2026, 10, 30, 17, 12);

const base = {
  accountId: 'acct-1',
  sure: true,
  decidedAt: AT,
  job: 'update',
} as const satisfies Partial<PanelRecord>;

export const BRIEF_RECORD: PanelRecord = {
  ...base,
  conversationId: 'conv-brief',
  decidedFrom: 'msg-brief-3',
  section: 'updates',
  treatment: 'brief',
  kind: 'shipping',
  short: 'Your desk lamp shipped and arrives Thursday.',
  facts: [
    { name: 'Arrives', value: 'Thursday, Dec 3' },
    { name: 'Carrier', value: 'Parcel Post, 1Z-EXAMPLE-0042' },
    { name: 'Order', value: '#20418' },
  ],
  why: 'It’s a shipping notice from a store you’ve ordered from before.',
  decidedBy: 'facts',
  headers: {
    from: { name: 'Lampwright', address: 'orders@lampwright.example' },
    subject: 'Your order has shipped',
    date: AT,
    unread: true,
    messageCount: 3,
  },
};

export const LINE_RECORD: PanelRecord = {
  ...base,
  conversationId: 'conv-line',
  decidedFrom: 'msg-line-1',
  section: 'newsletters',
  treatment: 'line',
  short: 'This week: three trail guides and a gear sale ending Sunday.',
  why: 'You read this newsletter most weeks.',
  decidedBy: 'decisions',
  headers: {
    from: { name: 'Hollow Creek Trails', address: 'news@trails.example' },
    subject: 'Trail notes, week 48',
    date: AT - 3_600_000,
    unread: false,
    messageCount: 1,
  },
};

export const FULL_RECORD: PanelRecord = {
  ...base,
  conversationId: 'conv-full',
  decidedFrom: 'msg-full-2',
  section: 'needsYou',
  treatment: 'full',
  job: 'ask',
  why: 'Mina asked you to look over the launch notes by Friday.',
  decidedBy: 'thinking',
  sure: false,
  model: 'example-model',
  headers: {
    from: { name: 'Mina Cho', address: 'mina@studio.example' },
    subject: 'Launch notes, can you look?',
    date: AT - 7_200_000,
    unread: true,
    messageCount: 2,
  },
};

export const RECORDS: readonly PanelRecord[] = [BRIEF_RECORD, LINE_RECORD, FULL_RECORD];
