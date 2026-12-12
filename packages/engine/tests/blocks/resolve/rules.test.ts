import assert from 'node:assert/strict';
import test from 'node:test';
import {
  actionsClash,
  compileBlocks,
  resolveConversation,
  rulesFor,
  topicClashPossible,
} from '../../../src/blocks/resolve';
import type { RuleAction, RuleBlock } from '../../../src/blocks/types';
import { AI_OFF, AI_ON, blocks, conv, DEFAULT_SECTIONS, loaded } from './fixtures';

const archive: RuleAction = { do: 'archive' };
const pin: RuleAction = { do: 'pin' };
const markRead: RuleAction = { do: 'markRead' };
const notify: RuleAction = { do: 'notify' };
const snooze = (days: number): RuleAction => ({ do: 'snooze', days });
const label = (name: string): RuleAction => ({ do: 'label', label: name });

type ClashRow = [a: RuleAction, b: RuleAction, clash: boolean];

const CLASHES: ClashRow[] = [
  [archive, pin, true],
  [archive, snooze(2), true],
  [pin, snooze(2), true],
  [snooze(2), snooze(3), true],
  [snooze(2), snooze(2), false],
  [markRead, notify, true],
  [archive, notify, true],
  [snooze(2), notify, true],
  [archive, archive, false],
  [archive, markRead, false],
  [archive, label('Shop'), false],
  [pin, notify, false],
  [label('Shop'), label('Kids'), false],
  [markRead, label('Shop'), false],
];

for (const [a, b, clash] of CLASHES) {
  test(`rules: ${JSON.stringify(a)} and ${JSON.stringify(b)} ${clash ? 'clash' : 'do not clash'}`, () => {
    assert.equal(actionsClash(a, b), clash);
    assert.equal(actionsClash(b, a), clash);
  });
}

const rule = (actions: RuleAction[], match: RuleBlock['match'] = {}): RuleBlock => ({
  match,
  actions,
});

function outcome(rules: ReturnType<typeof loaded<RuleBlock>>[], c = conv()) {
  const result = rulesFor(compileBlocks(blocks({ rules })), c, AI_ON);
  return {
    run: result.run.map(r => [r.action.do, ...r.rules]),
    clashes: result.clashes.map(x => [x.a.action.do, x.a.rules, x.b.action.do, x.b.rules]),
  };
}

test('rules: every matching rule runs, in name order', () => {
  const rules = [
    loaded('b-read', rule([markRead])),
    loaded('a-label', rule([label('Shop')], { sender: 'shop.example' })),
    loaded('c-other', rule([pin], { sender: 'other.test' })),
  ];
  assert.deepEqual(outcome(rules), {
    run: [
      ['label', 'a-label'],
      ['markRead', 'b-read'],
    ],
    clashes: [],
  });
});

test('rules: an action two rules ask for runs once, naming both', () => {
  const rules = [loaded('one', rule([archive])), loaded('two', rule([archive]), 'yours')];
  assert.deepEqual(outcome(rules), { run: [['archive', 'one', 'two']], clashes: [] });
});

test('rules: a clashing pair is skipped and named; the rest of those rules runs', () => {
  const rules = [
    loaded('tidy', rule([archive, label('Shop')])),
    loaded('keep', rule([pin]), 'yours'),
  ];
  assert.deepEqual(outcome(rules), {
    run: [['label', 'tidy']],
    clashes: [['pin', ['keep'], 'archive', ['tidy']]],
  });
});

test('rules: one action clashing with two skips all three and names both pairs', () => {
  const rules = [
    loaded('a', rule([archive])),
    loaded('b', rule([pin])),
    loaded('c', rule([snooze(3)])),
  ];
  assert.deepEqual(outcome(rules), {
    run: [],
    clashes: [
      ['archive', ['a'], 'pin', ['b']],
      ['archive', ['a'], 'snooze', ['c']],
      ['pin', ['b'], 'snooze', ['c']],
    ],
  });
});

test('rules: a clash inside one rule is named too', () => {
  assert.deepEqual(outcome([loaded('odd', rule([markRead, notify]))]), {
    run: [],
    clashes: [['markRead', ['odd'], 'notify', ['odd']]],
  });
});

test('rules: labels are one action whatever their case', () => {
  const rules = [loaded('a', rule([label('Shop')])), loaded('b', rule([label('shop')]))];
  assert.deepEqual(outcome(rules), { run: [['label', 'a', 'b']], clashes: [] });
});

test('resolveConversation: section, treatment and rules together', () => {
  const compiled = compileBlocks(
    blocks({
      sections: DEFAULT_SECTIONS,
      treatments: [loaded('updates', { match: { job: 'update' }, shape: 'line' })],
      rules: [loaded('shop', rule([label('Shop')], { sender: 'shop.example' }), 'yours')],
    }),
  );
  assert.deepEqual(resolveConversation(compiled, conv(), AI_ON), {
    section: { name: 'updates' },
    treatment: { name: 'updates', origin: 'ours', shape: 'line' },
    rules: { run: [{ action: label('Shop'), rules: ['shop'] }], clashes: [] },
  });
});

test('rules: with AI off a rule with a topic never runs, so "archive soccer" archives nothing', () => {
  const rules = [
    loaded('archiveSoccer', rule([archive], { topic: 'soccer' })),
    loaded('pinSoccerShop', rule([pin], { topic: 'soccer', sender: 'shop.example' })),
    loaded('readShop', rule([markRead], { sender: 'shop.example' })),
  ];
  const compiled = compileBlocks(blocks({ rules }));
  const c = conv({ topics: [{ topic: 'soccer', sure: true }] });
  assert.deepEqual(rulesFor(compiled, c, AI_OFF), {
    run: [{ action: markRead, rules: ['readShop'] }],
    clashes: [],
  });
  assert.deepEqual(
    rulesFor(compiled, c, AI_ON).run.map(r => r.action.do),
    ['markRead'],
  );
});

test('rules: a rule on mail awaiting a reply', () => {
  const rules = [loaded('pinWaiting', rule([pin], { awaitingReply: true }))];
  const compiled = compileBlocks(blocks({ rules }));
  assert.deepEqual(rulesFor(compiled, conv({}, { awaitingReply: true }), AI_OFF).run, [
    { action: pin, rules: ['pinWaiting'] },
  ]);
  assert.deepEqual(rulesFor(compiled, conv(), AI_OFF).run, []);
});

test('topicClashPossible: accounts for job and kind matchers a pending decider can rewrite', () => {
  const c = conv({ job: 'update', mailKind: null }, { sender: 'orders@shop.example' });
  const kindRule = compileBlocks(
    blocks({ rules: [loaded('pinKind', rule([pin], { kind: 'shipping' }))] }),
  );
  assert.equal(topicClashPossible(kindRule, c, AI_ON, archive), true);
  assert.equal(topicClashPossible(kindRule, c, AI_ON, markRead), false);

  const jobRule = compileBlocks(
    blocks({ rules: [loaded('pinAsk', rule([pin], { job: 'ask', sender: 'shop.example' }))] }),
  );
  assert.equal(topicClashPossible(jobRule, c, AI_ON, archive), true);

  const wrongSender = compileBlocks(
    blocks({ rules: [loaded('pinOther', rule([pin], { job: 'ask', sender: 'other.example' }))] }),
  );
  assert.equal(topicClashPossible(wrongSender, c, AI_ON, archive), false);
});
