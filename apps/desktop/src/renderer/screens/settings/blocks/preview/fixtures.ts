/** Made-up blocks for the preview and the tests: no real mail, addresses only on .example. */
import type { BlockComparison, BlockVersion, BlocksSnapshot } from '../source';

/** Nov 30 2026, 4:12 PM in UTC. */
export const NOW = Date.UTC(2026, 10, 30, 16, 12);
const HOUR = 3_600_000;

export const SNAPSHOT: BlocksSnapshot = {
  blocks: [
    {
      kind: 'section',
      name: 'needs-you',
      title: 'Needs you',
      origin: 'ours',
      summary: 'Mail that needs your answer',
      versions: 0,
    },
    {
      kind: 'section',
      name: 'people',
      title: 'People',
      origin: 'edited',
      summary: 'Mail from people you have written to, and from team.example',
      versions: 1,
    },
    {
      kind: 'section',
      name: 'receipts',
      title: 'Receipts',
      origin: 'yours',
      summary: 'Receipts and orders from shop.example',
      versions: 0,
    },
    {
      kind: 'treatment',
      name: 'newsletters',
      origin: 'ours',
      summary: 'Newsletters show as one line',
      versions: 0,
    },
    {
      kind: 'treatment',
      name: 'flights',
      origin: 'yours',
      summary: 'Flights show a brief: date, flight number and gate',
      versions: 0,
    },
    {
      kind: 'rule',
      name: 'shop-archive',
      origin: 'yours',
      summary: 'Archives mail from shop.example after 3 days',
      versions: 2,
    },
    {
      kind: 'rule',
      name: 'quiet-notices',
      origin: 'ours',
      summary: 'Marks notices from service accounts read',
      versions: 0,
    },
    {
      kind: 'theme',
      name: 'paper',
      origin: 'ours',
      summary: 'Aplos’s own colors, light and night',
      versions: 0,
    },
    {
      kind: 'theme',
      name: 'harbor',
      origin: 'yours',
      summary: 'Blue-gray canvas and a teal accent',
      versions: 0,
    },
    {
      kind: 'keys',
      name: 'standard',
      origin: 'edited',
      originalUpdated: true,
      summary: '42 keys; E archives in Lists and in the reader',
      versions: 1,
    },
  ],
  broken: [],
};

export const BROKEN: BlocksSnapshot['broken'] = [
  {
    kind: 'keys',
    name: 'vim',
    reason: 'A key is used twice in Lists: J.',
    fallback: 'none',
    versions: 1,
  },
  {
    kind: 'theme',
    name: 'neon',
    reason: 'Ink on Canvas is too faint to read at night (2.1 to 1; it needs 4.5 to 1).',
    fallback: 'none',
    versions: 0,
  },
  {
    kind: 'rule',
    name: 'shop-archive',
    reason: 'Rules can’t forward mail. They can archive, label, mark read, snooze, pin and notify.',
    fallback: 'none',
    versions: 2,
  },
  {
    kind: 'section',
    name: 'needs-you',
    reason: 'This file isn’t valid JSON: a comma is missing on line 4.',
    fallback: 'ours',
    versions: 1,
  },
];

/** Our defaults' summaries for the files edited above. */
export const DEFAULTS: Readonly<Record<string, string>> = {
  'section:people': 'Mail from people you have written to',
  'keys:standard': '42 keys; E archives in Lists',
};

export const HISTORY: Readonly<Record<string, readonly BlockVersion[]>> = {
  'rule:shop-archive': [
    {
      id: 'shop-2',
      savedAt: NOW - 2 * HOUR,
      summary: 'Archives mail from shop.example after 7 days',
    },
    { id: 'shop-1', savedAt: NOW - 50 * HOUR, summary: 'Labels mail from shop.example Shopping' },
  ],
  'section:people': [
    { id: 'people-1', savedAt: NOW - 26 * HOUR, summary: 'Mail from people you have written to' },
  ],
  'keys:standard': [
    { id: 'keys-1', savedAt: NOW - 5 * HOUR, summary: '42 keys; E archives in Lists' },
  ],
  'keys:vim': [{ id: 'vim-1', savedAt: NOW - 1 * HOUR, summary: '44 keys; J and K move in Lists' }],
  'section:needs-you': [
    {
      id: 'needs-1',
      savedAt: NOW - 3 * HOUR,
      summary: 'Mail that needs your answer, oldest first',
    },
  ],
};

/** The snapshot with the skipped files added, for the broken state. */
export const WITH_BROKEN: BlocksSnapshot = {
  blocks: SNAPSHOT.blocks.filter(b => !(b.kind === 'rule' && b.name === 'shop-archive')),
  broken: BROKEN,
};

/** keys/standard.json as you edited it, and as Aplos updated the original. */
export const COMPARISONS: Readonly<Record<string, BlockComparison>> = {
  'keys:standard': {
    mine: [
      '{',
      '  "lists": {',
      '    "mail.done": "E",',
      '    "mail.later": "H",',
      '    "mail.reply": "R"',
      '  },',
      '  "reader": {',
      '    "mail.done": "E",',
      '    "mail.next": "J"',
      '  }',
      '}',
    ].join('\n'),
    ours: [
      '{',
      '  "lists": {',
      '    "mail.done": "E",',
      '    "mail.later": "H",',
      '    "mail.pin": "P",',
      '    "mail.reply": "R"',
      '  },',
      '  "reader": {',
      '    "mail.next": "J"',
      '  }',
      '}',
    ].join('\n'),
  },
};
