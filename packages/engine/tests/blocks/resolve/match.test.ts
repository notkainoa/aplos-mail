import assert from 'node:assert/strict';
import test from 'node:test';
import { compileMatch, matches, senderMatches } from '../../../src/blocks/resolve';
import type { MatchUse } from '../../../src/blocks/resolve';
import type { Match } from '../../../src/blocks/types';
import { AI_OFF, AI_ON, conv, DAY, NOW } from './fixtures';

type Row = [label: string, match: Match, c: ReturnType<typeof conv>, ai: boolean, want: boolean];

const ROWS: Row[] = [
  ['an empty match is all mail', {}, conv(), true, true],
  ['job, one', { job: 'update' }, conv(), true, true],
  ['job, one, other job', { job: 'ask' }, conv(), true, false],
  ['job, any of', { job: ['ask', 'update'] }, conv(), true, true],
  ['kind', { kind: 'shipping' }, conv({ mailKind: 'shipping' }), true, true],
  [
    'kind ignores case and edge spaces',
    { kind: ' Shipping ' },
    conv({ mailKind: 'shipping' }),
    true,
    true,
  ],
  ['kind, other kind', { kind: 'flights' }, conv({ mailKind: 'shipping' }), true, false],
  [
    'kind, mail from a person has none',
    { kind: 'shipping' },
    conv({ mailKind: null }),
    true,
    false,
  ],
  ['kind, any of', { kind: ['flights', 'shipping'] }, conv({ mailKind: 'shipping' }), true, true],
  ['sender, address', { sender: 'orders@shop.example' }, conv(), true, true],
  ['sender, address ignores case', { sender: 'Orders@Shop.Example' }, conv(), true, true],
  ['sender, other address', { sender: 'news@shop.example' }, conv(), true, false],
  ['sender, domain', { sender: 'shop.example' }, conv(), true, true],
  [
    'sender, parent domain',
    { sender: 'shop.example' },
    conv({}, { sender: 'a@mail.shop.example' }),
    true,
    true,
  ],
  [
    'sender, look-alike domain',
    { sender: 'shop.example' },
    conv({}, { sender: 'a@myshop.example' }),
    true,
    false,
  ],
  [
    'sender, a subdomain does not match its parent',
    { sender: 'mail.shop.example' },
    conv(),
    true,
    false,
  ],
  ['sender, top-level name alone does not match', { sender: 'example' }, conv(), true, false],
  ['sender, any of', { sender: ['other.test', 'shop.example'] }, conv(), true, true],
  ['account', { account: 'me@home.test' }, conv(), true, true],
  ['account, other', { account: 'work@office.test' }, conv(), true, false],
  ['account, domain is not an account', { account: 'home.test' }, conv(), true, false],
  [
    'label, any of the conversation',
    { label: 'Kids' },
    conv({}, { labels: ['Work', 'kids'] }),
    true,
    true,
  ],
  ['label, none', { label: 'Kids' }, conv({}, { labels: ['Work'] }), true, false],
  ['label, any of', { label: ['Kids', 'Work'] }, conv({}, { labels: ['Work'] }), true, true],
  ['date, newer than', { date: { newerThanDays: 2 } }, conv(), true, true],
  ['date, not newer than', { date: { newerThanDays: 1 } }, conv(), true, false],
  [
    'date, older than',
    { date: { olderThanDays: 7 } },
    conv({}, { date: NOW - 8 * DAY }),
    true,
    true,
  ],
  [
    'date, not older than',
    { date: { olderThanDays: 7 } },
    conv({}, { date: NOW - 7 * DAY }),
    true,
    false,
  ],
  [
    'date, between',
    { date: { olderThanDays: 7, newerThanDays: 14 } },
    conv({}, { date: NOW - 10 * DAY }),
    true,
    true,
  ],
  ['written to, yes', { writtenTo: true }, conv({}, { writtenTo: true }), true, true],
  ['written to, no', { writtenTo: false }, conv({}, { writtenTo: true }), true, false],
  ['awaiting a reply', { awaitingReply: true }, conv({}, { awaitingReply: true }), true, true],
  ['awaiting a reply, answered', { awaitingReply: true }, conv(), true, false],
  ['not awaiting a reply', { awaitingReply: false }, conv(), true, true],
  [
    'awaiting a reply with AI off',
    { awaitingReply: true, job: 'update' },
    conv({}, { awaitingReply: true }),
    false,
    true,
  ],
  ['every field must hold', { job: 'update', sender: 'other.test' }, conv(), true, false],
  [
    'topic, the record holds it',
    { topic: "My kid's soccer team" },
    conv({ topics: [{ topic: "my kid's soccer team", sure: true }] }),
    true,
    true,
  ],
  [
    'topic, an unsure match still matches',
    { topic: 'soccer' },
    conv({ topics: [{ topic: 'soccer', sure: false }] }),
    true,
    true,
  ],
  ['topic, not checked yet', { topic: 'soccer' }, conv({ topics: null }), true, false],
  [
    'topic, checked for another topic',
    { topic: 'soccer' },
    conv({ topics: [{ topic: 'chess', sure: true }] }),
    true,
    false,
  ],
  [
    'topic, AI off falls back to fixed fields',
    { topic: 'soccer', job: 'update' },
    conv(),
    false,
    true,
  ],
  ['topic, AI off, fixed fields fail', { topic: 'soccer', job: 'ask' }, conv(), false, false],
  [
    'topic and fixed fields together',
    { topic: 'soccer', label: 'Kids' },
    conv({ topics: [{ topic: 'soccer', sure: true }] }),
    true,
    false,
  ],
];

for (const [label, match, c, ai, want] of ROWS) {
  test(`match: ${label}`, () => {
    assert.equal(matches(compileMatch(match), c, ai ? AI_ON : AI_OFF, 'section'), want);
  });
}

type UseRow = [label: string, match: Match, use: MatchUse, want: boolean];

const AI_OFF_ROWS: UseRow[] = [
  [
    'a section with topic and fixed fields falls back to them',
    { topic: 'soccer', job: 'update' },
    'section',
    true,
  ],
  ['a topic-only section matches nothing', { topic: 'soccer' }, 'section', false],
  [
    'a rule or treatment with a topic never applies',
    { topic: 'soccer', job: 'update' },
    'act',
    false,
  ],
  ['a topic-only rule or treatment never applies', { topic: 'soccer' }, 'act', false],
  ['a rule or treatment with no topic still applies', { job: 'update' }, 'act', true],
  ['an empty section is still all mail', {}, 'section', true],
];

for (const [label, match, use, want] of AI_OFF_ROWS) {
  test(`match, AI off: ${label}`, () => {
    const c = conv({ topics: [{ topic: 'soccer', sure: true }] });
    assert.equal(matches(compileMatch(match), c, AI_OFF, use), want);
  });
}

test('compileMatch: hasFixed says whether any fixed field is given', () => {
  assert.equal(compileMatch({ topic: 'soccer' }).hasFixed, false);
  assert.equal(compileMatch({}).hasFixed, false);
  assert.equal(compileMatch({ topic: 'soccer', awaitingReply: false }).hasFixed, true);
});

test('senderMatches: a sender with no @ matches only itself', () => {
  assert.equal(senderMatches('shop.example', new Set(['shop.example'])), true);
  assert.equal(senderMatches('mail.shop.example', new Set(['shop.example'])), false);
});
