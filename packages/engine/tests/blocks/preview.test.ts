import assert from 'node:assert/strict';
import test from 'node:test';
import { CORE_COMMANDS, describeMatch, previewBlock } from '../../src/blocks/check';
import type { BlockFile } from '../../src/blocks/types';

test('matches the RETHINK item 20 and brief examples verbatim', () => {
  const archiveShop: BlockFile = {
    kind: 'rule',
    name: 'archive-shop',
    block: {
      match: { sender: 'shop.example' },
      actions: [{ do: 'archive' }],
    },
  };
  assert.equal(previewBlock(archiveShop).summary, 'Archives mail from shop.example');

  const shippingBrief: BlockFile = {
    kind: 'treatment',
    name: 'shipping',
    block: {
      match: { kind: 'shipping' },
      shape: 'brief',
      facts: ['arrival date', 'carrier', 'tracking number'],
    },
  };
  assert.equal(
    previewBlock(shippingBrief).summary,
    'Shows shipping mail as a brief: arrival date, carrier, tracking number',
  );
});

test('previews sections with title, fallback name, topic and fixed fields', () => {
  const withTitle: BlockFile = {
    kind: 'section',
    name: 'needsYou',
    block: { title: 'Needs you', match: { job: 'ask' } },
  };
  assert.equal(
    previewBlock(withTitle).summary,
    'Section "Needs you": shows mail that asks you for something',
  );

  const topicOnly: BlockFile = {
    kind: 'section',
    name: 'soccer',
    block: { match: { topic: "my kid's soccer team" } },
  };
  assert.equal(
    previewBlock(topicOnly).summary,
    'Section "soccer": shows mail about "my kid\'s soccer team"',
  );

  const allMail: BlockFile = {
    kind: 'section',
    name: 'everything',
    block: { title: 'Everything', match: {} },
  };
  assert.equal(previewBlock(allMail).summary, 'Section "Everything": shows all mail');
});

test('previews every treatment shape', () => {
  assert.equal(
    previewBlock({
      kind: 'treatment',
      name: 'codes',
      block: { match: { kind: 'sign-in code' }, shape: 'line' },
    }).summary,
    'Shows sign-in code mail as one line',
  );
  assert.equal(
    previewBlock({
      kind: 'treatment',
      name: 'people',
      block: { match: { job: 'newPerson' }, shape: 'full' },
    }).summary,
    'Shows mail from new people in full',
  );
  assert.equal(
    previewBlock({
      kind: 'treatment',
      name: 'promos',
      block: { match: { sender: 'promo.example' }, shape: 'hidden' },
    }).summary,
    'Hides mail from promo.example',
  );
});

test('previews single-action and multi-action rules', () => {
  assert.equal(
    previewBlock({
      kind: 'rule',
      name: 'label-receipts',
      block: { match: { kind: 'receipt' }, actions: [{ do: 'label', label: 'Receipts' }] },
    }).summary,
    'Labels receipt mail as Receipts',
  );
  assert.equal(
    previewBlock({
      kind: 'rule',
      name: 'read-news',
      block: { match: { sender: 'news@shop.example' }, actions: [{ do: 'markRead' }] },
    }).summary,
    'Marks mail from news@shop.example as read',
  );
  assert.equal(
    previewBlock({
      kind: 'rule',
      name: 'snooze-one',
      block: { match: { sender: 'shop.example' }, actions: [{ do: 'snooze', days: 1 }] },
    }).summary,
    'Snoozes mail from shop.example for 1 day',
  );
  assert.equal(
    previewBlock({
      kind: 'rule',
      name: 'pin-asks',
      block: { match: { job: 'ask' }, actions: [{ do: 'pin' }] },
    }).summary,
    'Pins mail that asks you for something',
  );
  assert.equal(
    previewBlock({
      kind: 'rule',
      name: 'notify-asks',
      block: { match: { job: 'ask' }, actions: [{ do: 'notify' }] },
    }).summary,
    'Notifies you about mail that asks you for something',
  );

  const multi: BlockFile = {
    kind: 'rule',
    name: 'tidy-receipts',
    block: {
      match: { kind: 'receipt' },
      actions: [{ do: 'label', label: 'Receipts' }, { do: 'markRead' }, { do: 'snooze', days: 3 }],
    },
  };
  assert.equal(
    previewBlock(multi).summary,
    'For receipt mail: labels as Receipts, marks as read and snoozes for 3 days',
  );
});

test('previews theme, keys and home blocks', () => {
  assert.equal(
    previewBlock({ kind: 'theme', name: 'paper', block: { light: {}, night: {} } }).summary,
    'Theme "paper": uses the default light and night colours',
  );

  const warmTheme = previewBlock({
    kind: 'theme',
    name: 'warm',
    block: {
      light: { '--accent': '#114b8a', '--canvas': '#fcfcfb' },
      night: { '--accent': '#90b8e8' },
    },
  });
  assert.equal(
    warmTheme.summary,
    'Theme "warm": changes 2 light colours (--accent, --canvas) and 1 night colour (--accent)',
  );
  assert.deepEqual(warmTheme.details, [
    'Light --accent: #114b8a',
    'Light --canvas: #fcfcfb',
    'Night --accent: #90b8e8',
  ]);

  const keysPreview = previewBlock(
    {
      kind: 'keys',
      name: 'mine',
      block: {
        bindings: {
          list: { e: 'mail.done', 'hold r': 'mail.dictateReply', g: 'soccer.schedule' },
        },
      },
    },
    {
      commands: [
        ...CORE_COMMANDS,
        { id: 'soccer.schedule', label: 'Show soccer schedule', contexts: ['list'] },
      ],
    },
  );
  assert.equal(
    keysPreview.summary,
    'Keys "mine": Done: E in list; Dictate a reply: Hold R in list; Show soccer schedule: G in list',
  );
  assert.equal(keysPreview.details.length, 3);

  assert.equal(
    previewBlock({
      kind: 'keys',
      name: 'empty',
      block: { bindings: {} },
    }).summary,
    'Keys "empty": no key bindings',
  );

  assert.equal(
    previewBlock({
      kind: 'home',
      name: 'home',
      block: { sections: ['needsYou', 'updates', 'newPeople'] },
    }).summary,
    'Home order: needsYou, updates, newPeople',
  );
  assert.equal(
    previewBlock({ kind: 'home', name: 'home', block: { sections: [] } }).summary,
    'Home order: no sections',
  );
});

test('describeMatch handles combined fields, dates and writtenTo', () => {
  assert.equal(
    describeMatch({
      sender: ['a.example', 'b.example'],
      account: 'me@mail.example',
      label: 'Orders',
      date: { newerThanDays: 14, olderThanDays: 2 },
      writtenTo: true,
    }),
    'mail from a.example or b.example, in me@mail.example, labelled Orders, from the last 14 days and older than 2 days, from people you have written to',
  );
  assert.equal(describeMatch({ writtenTo: false }), 'mail from senders you have not written to');
  assert.equal(describeMatch({ awaitingReply: true }), "mail where you're waiting on a reply");
  assert.equal(describeMatch({ awaitingReply: false }), "mail where you're not waiting on a reply");
  assert.equal(
    previewBlock({
      kind: 'section',
      name: 'waitingOn',
      block: {
        title: 'Waiting on',
        match: { awaitingReply: true } as BlockFile['block'] extends { match: infer M } ? M : never,
      },
    }).summary,
    'Section "Waiting on": shows mail where you\'re waiting on a reply',
  );
});
