/**
 * Invented machine mail for the kinds review's tests and preview states (example and example.test domains only),
 * served by the first look's fake panel host until the real one lands on `next`.
 */
import type { PanelRecord } from '@aplos/contract/panels/protocol';

const HOUR = 3_600_000;

interface DemoKind {
  readonly kind?: string;
  readonly job: PanelRecord['job'];
  readonly section: string;
  readonly treatment: PanelRecord['treatment'];
  readonly name: string;
  readonly address: string;
  readonly subject: string;
  readonly why: string;
  readonly count: number;
  readonly facts?: readonly string[];
}

const KINDS: readonly DemoKind[] = [
  {
    kind: 'shipping',
    job: 'update',
    section: 'updates',
    treatment: 'brief',
    name: 'Parcel Post',
    address: 'track@parcelpost.example',
    subject: 'Your order is out for delivery',
    why: 'A shipping notice for your order.',
    count: 9,
    facts: ['arrival date', 'carrier', 'tracking number'],
  },
  {
    kind: 'app-alerts',
    job: 'other',
    section: 'everythingElse',
    treatment: 'line',
    name: 'Taskboard',
    address: 'alerts@taskboard.example',
    subject: 'Robin moved a card to Review',
    why: 'An app notice about a change.',
    count: 7,
  },
  {
    kind: 'bills',
    job: 'update',
    section: 'updates',
    treatment: 'brief',
    name: 'City Power',
    address: 'billing@citypower.example',
    subject: 'Your bill is ready',
    why: 'A bill with a due date.',
    count: 5,
    facts: ['amount', 'due date', 'who to pay'],
  },
  {
    kind: 'receipts',
    job: 'record',
    section: 'receipts',
    treatment: 'hidden',
    name: 'Corner Books',
    address: 'orders@cornerbooks.example',
    subject: 'Your receipt',
    why: 'A receipt for something you bought.',
    count: 4,
  },
  {
    kind: 'sign-in-codes',
    job: 'update',
    section: 'updates',
    treatment: 'line',
    name: 'Harbor Bank',
    address: 'no-reply@harbor.example',
    subject: 'Your sign-in code',
    why: 'A sign-in code you asked for.',
    count: 3,
  },
  {
    job: 'read',
    section: 'newsletters',
    treatment: 'full',
    name: 'Garden Notes',
    address: 'letters@garden.example',
    subject: 'What to plant in December',
    why: 'A newsletter you signed up for.',
    count: 2,
  },
  {
    kind: 'promo',
    job: 'other',
    section: 'everythingElse',
    treatment: 'hidden',
    name: 'Trail Outfitters',
    address: 'deals@trail.example',
    subject: 'Winter sale starts today',
    why: 'A sale from a shop you bought from.',
    count: 6,
  },
];

function recordOf(demo: DemoKind, i: number, now: number): PanelRecord {
  const date = now - (i * 30 + 2) * HOUR;
  return {
    conversationId: `${demo.kind ?? demo.job}-${i}`,
    accountId: 'acct-demo',
    decidedFrom: `${demo.kind ?? demo.job}-${i}-m`,
    job: demo.job,
    ...(demo.kind ? { kind: demo.kind } : {}),
    section: demo.section,
    treatment: demo.treatment,
    ...(demo.facts ? { facts: demo.facts.map(name => ({ name, value: 'example' })) } : {}),
    why: demo.why,
    sure: true,
    decidedBy: 'facts',
    decidedAt: date,
    headers: {
      from: { name: demo.name, address: demo.address },
      subject: demo.subject,
      date,
      unread: i === 0,
      messageCount: 1,
    },
  };
}

/** One record older than two weeks, which the review leaves out. */
function oldRecord(now: number): PanelRecord {
  const base = recordOf(KINDS[KINDS.length - 2]!, 0, now);
  const date = now - 20 * 24 * HOUR;
  return {
    ...base,
    conversationId: 'old-1',
    kind: 'old-kind',
    headers: { ...base.headers, date },
  };
}

export function fakeKindRecords(now: number): PanelRecord[] {
  const records = KINDS.flatMap(demo =>
    Array.from({ length: demo.count }, (_, i) => recordOf(demo, i, now)),
  );
  return [...records, oldRecord(now)];
}
