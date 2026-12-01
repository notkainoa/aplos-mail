import assert from 'node:assert/strict';
import test from 'node:test';
import { compileBlocks, rematchFixed } from '../../../src/blocks/resolve';
import type { RematchItem } from '../../../src/blocks/resolve';
import { AI_OFF, AI_ON, blocks, conv, DAY, DEFAULT_SECTIONS, loaded, NOW } from './fixtures';

const BRIEF_FACTS = ['arrival date', 'carrier', 'tracking number'];

const compiled = compileBlocks(
  blocks({
    home: ['soccer', 'shop', ...DEFAULT_SECTIONS.map(s => s.name)],
    sections: [
      ...DEFAULT_SECTIONS,
      loaded('shop', { match: { sender: 'shop.example', date: { newerThanDays: 14 } } }, 'yours'),
      loaded('soccer', { match: { topic: 'soccer', account: 'me@home.test' } }, 'yours'),
    ],
    treatments: [
      loaded('shipping', { match: { kind: 'shipping' }, shape: 'brief', facts: BRIEF_FACTS }),
      loaded('updates', { match: { job: 'update' }, shape: 'line' }),
    ],
  }),
);

const ITEMS: RematchItem[] = [
  { id: 'same', conversation: conv({ section: 'shop', treatment: 'line' }) },
  { id: 'moves', conversation: conv({ section: 'updates', treatment: 'line' }) },
  {
    id: 'old',
    conversation: conv({ section: 'shop', treatment: 'line' }, { date: NOW - 30 * DAY }),
  },
  {
    id: 'brief',
    conversation: conv(
      {
        mailKind: 'shipping',
        section: 'shop',
        treatment: 'line',
        facts: [{ name: 'Carrier', value: 'Post' }],
      },
      { sender: 'a@other.test' },
    ),
  },
  {
    id: 'soccer',
    conversation: conv({
      section: 'updates',
      treatment: 'line',
      topics: [{ topic: 'soccer', sure: true }],
    }),
  },
  {
    id: 'corrected',
    conversation: conv({ section: 'needsYou', treatment: 'full', decidedBy: 'you' }),
  },
  {
    id: 'nothing',
    conversation: conv(
      { job: 'other', section: 'custom', treatment: 'hidden' },
      { account: 'w@office.test', sender: 'a@other.test' },
    ),
  },
];

test('rematch: only conversations that move are changes; a correction never moves', () => {
  const { changes } = rematchFixed(compiled, ITEMS, AI_ON);
  assert.deepEqual(
    changes.map(c => [c.id, c.section?.name ?? null, c.treatment?.shape ?? null]),
    [
      ['moves', 'shop', 'line'],
      ['old', 'updates', 'line'],
      ['brief', 'updates', 'full'],
      ['soccer', 'soccer', 'line'],
      ['nothing', 'everythingElse', null],
    ],
  );
});

test('rematch: the slow speed gets unchecked topics and briefs missing facts', () => {
  const { slow } = rematchFixed(compiled, ITEMS, AI_ON);
  assert.deepEqual(slow, [
    { id: 'same', topics: ['soccer'], facts: false },
    { id: 'moves', topics: ['soccer'], facts: false },
    { id: 'old', topics: ['soccer'], facts: false },
    { id: 'brief', topics: ['soccer'], facts: true },
    { id: 'corrected', topics: ['soccer'], facts: false },
  ]);
});

test('rematch: with AI off topics fall back to fixed fields and nothing is slow', () => {
  const { changes, slow } = rematchFixed(compiled, ITEMS, AI_OFF);
  assert.deepEqual(slow, []);
  assert.deepEqual(
    changes.map(c => [c.id, c.section?.name ?? null]),
    [
      ['same', 'soccer'],
      ['moves', 'soccer'],
      ['old', 'soccer'],
      ['brief', 'soccer'],
      ['soccer', 'soccer'],
      ['nothing', 'everythingElse'],
    ],
  );
});

test('rematch: 50,000 conversations in one pass', () => {
  const many: RematchItem[] = Array.from({ length: 50_000 }, (_, i) => ({
    id: `c${i}`,
    conversation: conv(
      {
        job: i % 2 ? 'update' : 'ask',
        section: 'updates',
        treatment: 'line',
        topics: [{ topic: 'soccer', sure: false }],
      },
      { sender: `s${i % 50}@shop${i % 7}.example`, date: NOW - (i % 30) * DAY },
    ),
  }));
  const started = performance.now();
  const { changes } = rematchFixed(compiled, many, AI_ON);
  assert.equal(changes.length, 50_000);
  assert.ok(performance.now() - started < 5_000);
});

test('rematch: a brief is shown in full until its facts are copied, and once they are it is a brief', () => {
  const shipping = (facts: { name: string; value: string }[]) =>
    conv(
      { mailKind: 'shipping', section: 'updates', treatment: 'line', facts },
      { sender: 'a@other.test' },
    );
  const held = BRIEF_FACTS.map(name => ({ name, value: 'made-up' }));
  const items: RematchItem[] = [
    { id: 'missing', conversation: shipping([{ name: 'carrier', value: 'Post' }]) },
    { id: 'held', conversation: shipping(held) },
  ];
  for (const options of [AI_ON, AI_OFF]) {
    const { changes } = rematchFixed(compiled, items, options);
    assert.deepEqual(
      changes.map(c => [c.id, c.treatment]),
      [
        ['missing', { name: 'shipping', origin: 'ours', shape: 'full' }],
        ['held', { name: 'shipping', origin: 'ours', shape: 'brief', facts: BRIEF_FACTS }],
      ],
    );
  }
});

test('rematch: mail awaiting a reply moves to Waiting on, and back once answered', () => {
  const waiting = compileBlocks(
    blocks({
      home: ['waitingOn', ...DEFAULT_SECTIONS.map(s => s.name)],
      sections: [...DEFAULT_SECTIONS, loaded('waitingOn', { match: { awaitingReply: true } })],
    }),
  );
  const items: RematchItem[] = [
    {
      id: 'sent',
      conversation: conv({ job: 'ask', section: 'needsYou' }, { awaitingReply: true }),
    },
    { id: 'answered', conversation: conv({ job: 'ask', section: 'waitingOn' }) },
    { id: 'still', conversation: conv({ section: 'waitingOn' }, { awaitingReply: true }) },
  ];
  for (const options of [AI_ON, AI_OFF]) {
    const { changes } = rematchFixed(waiting, items, options);
    assert.deepEqual(
      changes.map(c => [c.id, c.section?.name]),
      [
        ['sent', 'waitingOn'],
        ['answered', 'needsYou'],
      ],
    );
  }
});

test('rematch: with AI off a topic-only section takes nothing and a topic treatment hides nothing', () => {
  const topicOnly = compileBlocks(
    blocks({
      home: ['soccer', ...DEFAULT_SECTIONS.map(s => s.name)],
      sections: [...DEFAULT_SECTIONS, loaded('soccer', { match: { topic: 'soccer' } }, 'yours')],
      treatments: [loaded('hideSoccer', { match: { topic: 'soccer' }, shape: 'hidden' }, 'yours')],
    }),
  );
  const c = conv({
    job: 'ask',
    section: 'soccer',
    treatment: 'hidden',
    topics: [{ topic: 'soccer', sure: true }],
  });
  const stays = conv({ section: 'updates', treatment: 'hidden', topics: c.record.topics });
  const items: RematchItem[] = [
    { id: 'ask', conversation: c },
    { id: 'update', conversation: stays },
  ];
  const { changes } = rematchFixed(topicOnly, items, AI_OFF);
  assert.deepEqual(changes, [
    { id: 'ask', section: { name: 'needsYou' }, treatment: null },
    { id: 'update', section: { name: 'updates' }, treatment: null },
  ]);
});
