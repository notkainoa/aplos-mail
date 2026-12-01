import assert from 'node:assert/strict';
import test from 'node:test';
import { compileBlocks, sectionFor } from '../../../src/blocks/resolve';
import { AI_OFF, AI_ON, blocks, conv, DEFAULT_SECTIONS, loaded } from './fixtures';

const soccer = loaded(
  'soccer',
  { title: 'Soccer', match: { topic: "my kid's soccer team" } },
  'yours',
);
const kidsLabel = loaded('kids', { match: { label: 'Kids' } }, 'yours');
const shop = loaded('shop', { match: { sender: 'shop.example' } }, 'yours');
const SOCCER_MATCH = { topics: [{ topic: "my kid's soccer team", sure: false }] };

type Row = [
  label: string,
  home: readonly string[],
  c: ReturnType<typeof conv>,
  ai: boolean,
  want: string | null,
];

const soccerKids = loaded(
  'soccerKids',
  { match: { topic: "my kid's soccer team", label: 'Kids' } },
  'yours',
);
const waitingOn = loaded('waitingOn', { title: 'Waiting on', match: { awaitingReply: true } });
const ALL = [...DEFAULT_SECTIONS, soccer, soccerKids, kidsLabel, shop, waitingOn];
const DEFAULT_HOME = DEFAULT_SECTIONS.map(s => s.name);

const ROWS: Row[] = [
  ['each default job has its section', DEFAULT_HOME, conv({ job: 'ask' }), true, 'needsYou'],
  ['an update goes to Updates', DEFAULT_HOME, conv(), true, 'updates'],
  [
    'never asked for goes to Everything else',
    DEFAULT_HOME,
    conv({ job: 'other' }),
    true,
    'everythingElse',
  ],
  ['first in home order wins', ['shop', ...DEFAULT_HOME], conv(), true, 'shop'],
  ['order decides, not the file', [...DEFAULT_HOME, 'shop'], conv(), true, 'updates'],
  [
    'a topic section takes its match',
    ['soccer', ...DEFAULT_HOME],
    conv(SOCCER_MATCH),
    true,
    'soccer',
  ],
  [
    'a topic section passes over unchecked mail',
    ['soccer', ...DEFAULT_HOME],
    conv(),
    true,
    'updates',
  ],
  [
    'with AI off a topic-only section matches nothing, so it cannot swallow Needs you',
    ['soccer', ...DEFAULT_HOME],
    conv({ job: 'ask', ...SOCCER_MATCH }),
    false,
    'needsYou',
  ],
  [
    'with AI off a topic section with fixed fields falls back to them',
    ['soccerKids', ...DEFAULT_HOME],
    conv({}, { labels: ['Kids'] }),
    false,
    'soccerKids',
  ],
  [
    'with AI on a topic section with fixed fields needs the topic too',
    ['soccerKids', ...DEFAULT_HOME],
    conv({}, { labels: ['Kids'] }),
    true,
    'updates',
  ],
  [
    'a Waiting on section takes mail awaiting a reply',
    ['waitingOn', ...DEFAULT_HOME],
    conv({ job: 'ask' }, { awaitingReply: true }),
    true,
    'waitingOn',
  ],
  [
    'a Waiting on section passes over answered mail',
    ['waitingOn', ...DEFAULT_HOME],
    conv({ job: 'ask' }),
    true,
    'needsYou',
  ],
  ['a label section', ['kids', ...DEFAULT_HOME], conv({}, { labels: ['Kids'] }), true, 'kids'],
  [
    'a section the home file does not list comes after, by name',
    ['needsYou'],
    conv({ job: 'other' }),
    true,
    'everythingElse',
  ],
  [
    'unlisted sections are tried by name',
    ['needsYou'],
    conv({ job: 'update' }, { labels: ['Kids'] }),
    true,
    'kids',
  ],
];

for (const [label, home, c, ai, want] of ROWS) {
  test(`section: ${label}`, () => {
    const compiled = compileBlocks(blocks({ home, sections: ALL }));
    assert.equal(sectionFor(compiled, c, ai ? AI_ON : AI_OFF)?.name ?? null, want);
  });
}

test('section: one conversation is in one section even when several match', () => {
  const compiled = compileBlocks(blocks({ home: ['kids', 'shop', 'updates'], sections: ALL }));
  const c = conv({}, { labels: ['Kids'] });
  const all = compiled.sections.filter(s => s.match.fixed(c, AI_ON.now)).map(s => s.name);
  assert.deepEqual(all.slice(0, 3), ['kids', 'shop', 'updates']);
  assert.deepEqual(sectionFor(compiled, c, AI_ON), { name: 'kids' });
});

test('section: a topic match says how sure it was', () => {
  const compiled = compileBlocks(blocks({ home: ['soccer'], sections: [soccer] }));
  assert.deepEqual(sectionFor(compiled, conv(SOCCER_MATCH), AI_ON), {
    name: 'soccer',
    topicSure: false,
  });
  assert.equal(sectionFor(compiled, conv(SOCCER_MATCH), AI_OFF), null);
});

test('section: none matches', () => {
  const compiled = compileBlocks(blocks({ sections: [shop] }));
  assert.equal(sectionFor(compiled, conv({}, { sender: 'a@other.test' }), AI_ON), null);
});

test('section: names the home file lists with no file are skipped and named, listed twice counts once', () => {
  const compiled = compileBlocks(
    blocks({ home: ['gone', 'shop', 'shop', 'updates'], sections: [...DEFAULT_SECTIONS, shop] }),
  );
  assert.deepEqual(compiled.missingFromHome, ['gone']);
  assert.deepEqual(
    compiled.sections.map(s => s.name),
    ['shop', 'updates', 'everythingElse', 'needsYou', 'newPeople', 'newsletters', 'records'],
  );
});
