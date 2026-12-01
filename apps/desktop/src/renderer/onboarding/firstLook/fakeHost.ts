/**
 * A small fake panel host for the first look's tests and preview states, until the real panel host lands on `next`.
 * It answers `readSection` from invented records (example.com and example.test only) and can refuse every read.
 */
import {
  PANEL_PROTOCOL_VERSION,
  type CoreToPanel,
  type PanelRecord,
  type PanelToCore,
} from '@aplos/contract/panels/protocol';
import type { PanelHost } from './firstLook.model';

const HOUR = 3_600_000;

interface DemoLetter {
  readonly id: string;
  readonly section: string;
  readonly job: PanelRecord['job'];
  readonly name: string;
  readonly address: string;
  readonly subject: string;
  readonly why: string;
  readonly hoursAgo: number;
  readonly unread: boolean;
  readonly kind?: string;
}

const LETTERS: readonly DemoLetter[] = [
  {
    id: 'fl-1',
    section: 'needsYou',
    job: 'ask',
    name: 'Priya Shah',
    address: 'priya@northwind.example',
    subject: 'Can you sign off on the venue by Friday?',
    why: 'A question from someone you write to.',
    hoursAgo: 1,
    unread: true,
  },
  {
    id: 'fl-2',
    section: 'needsYou',
    job: 'ask',
    name: 'Marco Ruiz',
    address: 'marco@ruiz-studio.example',
    subject: 'Draft contract, two changes',
    why: 'Marco answered your last email.',
    hoursAgo: 4,
    unread: true,
  },
  {
    id: 'fl-3',
    section: 'updates',
    job: 'update',
    name: 'Parcel Post',
    address: 'track@parcelpost.example',
    subject: 'Your package arrives tomorrow',
    why: 'A shipping notice for your order.',
    hoursAgo: 2,
    unread: false,
    kind: 'shipping',
  },
  {
    id: 'fl-4',
    section: 'updates',
    job: 'update',
    name: 'City Library',
    address: 'notices@library.example',
    subject: 'Two books are due Monday',
    why: 'A due date from a place you use.',
    hoursAgo: 9,
    unread: false,
    kind: 'reminder',
  },
  {
    id: 'fl-5',
    section: 'newPeople',
    job: 'newPerson',
    name: 'Ana Costa',
    address: 'ana.costa@example.test',
    subject: 'Introduction from Jordan',
    why: 'Ana has not written to you before.',
    hoursAgo: 6,
    unread: true,
  },
  {
    id: 'fl-6',
    section: 'waitingOn',
    job: 'other',
    name: 'Lee Park',
    address: 'lee@harbor.example',
    subject: 'Quote for the new shelves',
    why: 'You asked Lee three days ago. No answer yet.',
    hoursAgo: 72,
    unread: false,
  },
  {
    id: 'fl-7',
    section: 'newsletters',
    job: 'read',
    name: 'Weekly Garden',
    address: 'hello@garden.example',
    subject: 'Ten plants for shade',
    why: 'A newsletter you signed up for.',
    hoursAgo: 12,
    unread: true,
    kind: 'newsletter',
  },
];

function recordOf(letter: DemoLetter, now: number): PanelRecord {
  return {
    conversationId: letter.id,
    accountId: 'acct-demo',
    decidedFrom: `${letter.id}-m1`,
    job: letter.job,
    ...(letter.kind ? { kind: letter.kind } : {}),
    section: letter.section,
    treatment: 'line',
    why: letter.why,
    sure: true,
    decidedBy: 'facts',
    decidedAt: now,
    headers: {
      from: { name: letter.name, address: letter.address },
      subject: letter.subject,
      date: now - letter.hoursAgo * HOUR,
      unread: letter.unread,
      messageCount: 1,
    },
  };
}

/** Invented records, every one decided by the plain facts (no AI key). */
export function fakeRecords(now: number): PanelRecord[] {
  return LETTERS.map(letter => recordOf(letter, now));
}

export interface FakeHostOptions {
  readonly records?: readonly PanelRecord[];
  /** Refuse every read, as a core would when the grant does not cover a section. */
  readonly refuse?: boolean;
}

function answer(message: PanelToCore, options: FakeHostOptions): CoreToPanel {
  if (message.type !== 'readSection') throw new Error(`fake host: ${message.type} is not faked`);
  const { req, section, limit } = message;
  if (options.refuse) {
    return { v: PANEL_PROTOCOL_VERSION, type: 'readRefused', req, reason: 'Not allowed' };
  }
  const records = (options.records ?? []).filter(r => r.section === section).slice(0, limit);
  return { v: PANEL_PROTOCOL_VERSION, type: 'section', req, section, records };
}

/** A fake core for the first look. `requests` records every message it got, for tests. */
export function createFakeHost(
  options: FakeHostOptions = {},
): PanelHost & { readonly requests: PanelToCore[] } {
  const requests: PanelToCore[] = [];
  return {
    requests,
    request: async message => {
      requests.push(message);
      return answer(message, options);
    },
  };
}
