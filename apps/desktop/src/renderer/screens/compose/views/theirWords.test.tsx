/** A reply on the compose page shows the words it answers as the person wrote them (RETHINK.md Part 1 item 7). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MessageBody } from '../../../data';
import { theirCaption, theirText, TheirWordsView } from './TheirWords';

const WORDS =
  'Could you send the photos from the lake by Friday? Ask Sam about the 14:30 ferry too.';
const QUOTE = '\n\nOn Mon, you wrote:\n> Here are the plans.';

const body = (text: string, quoted: MessageBody['quoted'] = []): MessageBody => ({
  messageId: 'm1',
  bodyKind: 'text',
  text,
  quoted,
  quotedCount: quoted.length,
  hasRemoteImages: false,
});

test('their own words are shown in full, without the quoted history under them', () => {
  const text = WORDS + QUOTE;
  const got = theirText(body(text, [{ start: WORDS.length, end: text.length }]), 'Could you…');
  assert.equal(got, WORDS);
});

test('a `>` quote the engine did not mark is left out too, and an all-quote body shows nothing', () => {
  assert.equal(theirText(body(`${WORDS}\n\n> Here are the plans.\n> Alex`), 'Could you…'), WORDS);
  assert.equal(theirText(body('> Here are the plans.\n> Alex'), 'Here are'), '');
});

test('until the body is in, the snippet stands in', () => {
  assert.equal(theirText(undefined, ' Could you send the photos '), 'Could you send the photos');
});

test('the region names who wrote it and holds the exact words', () => {
  const caption = theirCaption({ from: { address: 'wren@friends.example', name: 'Wren Park' } });
  assert.equal(caption, 'Wren Park wrote');
  const html = renderToStaticMarkup(<TheirWordsView caption={caption} text={WORDS} />);
  assert.match(html, /aria-label="Wren Park wrote"/);
  assert.match(html, /aplos-compose-quote/);
  assert.ok(html.includes('Ask Sam about the 14:30 ferry too.'));
});

test('a sender with no name is named by address', () => {
  assert.equal(
    theirCaption({ from: { address: 'wren@friends.example' } }),
    'wren@friends.example wrote',
  );
});
