// Made-up Home records (reserved .example domains only) for the panel's tests, stories and perf run.
import type { PanelRecord } from '@aplos/contract/panels/protocol';

const NOW = Date.UTC(2026, 10, 30, 17, 0);
const HOUR = 3_600_000;

type Seed = Pick<PanelRecord, 'section' | 'treatment' | 'job'> & {
  readonly name: string;
  readonly subject: string;
  readonly short?: string;
  readonly facts?: PanelRecord['facts'];
  readonly unread?: boolean;
};

const SEEDS: readonly Seed[] = [
  {
    section: 'needsYou',
    treatment: 'full',
    job: 'ask',
    name: 'Maya Lindqvist',
    subject: 'Can you review the venue contract by Thursday?',
    short: 'Maya needs your sign-off on the venue contract by Thursday.',
    unread: true,
  },
  {
    section: 'needsYou',
    treatment: 'brief',
    job: 'ask',
    name: 'Jordan Park',
    subject: 'Quick question about the offsite dates',
    short: 'Jordan asks whether the offsite can move to December 12.',
    facts: [
      { name: 'Proposed date', value: 'Fri, Dec 12' },
      { name: 'Reply by', value: 'Wednesday' },
    ],
  },
  {
    section: 'updates',
    treatment: 'brief',
    job: 'update',
    name: 'Northwind Air',
    subject: 'Your flight to Lisbon is confirmed',
    short: 'Your Lisbon flight is booked for Dec 14.',
    facts: [
      { name: 'Flight', value: 'NW 482' },
      { name: 'Departs', value: 'Dec 14, 08:35' },
      { name: 'Confirmation', value: 'QX7R2M' },
    ],
    unread: true,
  },
  {
    section: 'updates',
    treatment: 'line',
    job: 'update',
    name: 'Fernhill Bank',
    subject: 'Your November statement is ready',
    short: 'Your November statement is ready; nothing is due.',
  },
  {
    section: 'updates',
    treatment: 'line',
    job: 'read',
    name: 'The Quiet Weekly',
    subject: 'Issue 112: slow software',
    short: 'This week: slow software, and why it lasts.',
  },
  {
    section: 'updates',
    treatment: 'hidden',
    job: 'other',
    name: 'Promo Desk',
    subject: 'Never shown',
  },
  {
    section: 'newPeople',
    treatment: 'full',
    job: 'newPerson',
    name: 'Ravi Menon',
    subject: 'Introduction from Ana',
    short: 'Ravi, introduced by Ana, would like to talk about the grant.',
    unread: true,
  },
  {
    section: 'waitingOn',
    treatment: 'line',
    job: 'ask',
    name: 'Studio Alder',
    subject: 'Re: Updated quote',
    short: 'You asked Studio Alder for an updated quote on Nov 24.',
  },
];

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z]+/g, '.');
}

export function homeRecord(seed: Seed, i: number): PanelRecord {
  const date = NOW - i * HOUR;
  return {
    conversationId: `c${i}`,
    accountId: 'a1',
    decidedFrom: `m${i}`,
    job: seed.job,
    section: seed.section,
    treatment: seed.treatment,
    ...(seed.short ? { short: seed.short } : {}),
    ...(seed.facts ? { facts: seed.facts } : {}),
    why: `${seed.name} wrote to you directly, so it sits in this section.`,
    sure: true,
    decidedBy: 'facts',
    decidedAt: date,
    headers: {
      from: { name: seed.name, address: `${slug(seed.name)}@mail.example` },
      subject: seed.subject,
      date,
      unread: seed.unread ?? false,
      messageCount: 1 + (i % 3),
    },
  };
}

/** The small mixed Home the screenshots show: every section and every treatment, one hidden. */
export function sampleHome(): PanelRecord[] {
  return SEEDS.map((seed, i) => homeRecord(seed, i));
}

/** `count` conversations spread across the four sections, for the 10,000-row scroll budget. */
export function largeHome(count: number): PanelRecord[] {
  const records: PanelRecord[] = [];
  for (let i = 0; i < count; i += 1) records.push(homeRecord(SEEDS[i % SEEDS.length], i));
  return records;
}

export const FIXTURE_NOW = NOW;
