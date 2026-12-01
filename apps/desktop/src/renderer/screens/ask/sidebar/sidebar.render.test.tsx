/** Render checks for the sidebar agent (renderToStaticMarkup, no DOM): the Undo line, the card, and the design bans. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { states } from './preview/states';

const BANNED = [
  /sparkle/i,
  /wand/i,
  /✨|⭐|★|☆|🪄|🤖|🧠/u,
  /magic/i,
  /ai-powered/i,
  /copilot/i,
  /\bbeta\b/i,
];
const KEY_CHARS = /sk-[A-Za-z0-9]|bearer [a-z0-9]|xox[baprs]-/i;

const text = (markup: string) =>
  markup
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

for (const [name, entry] of Object.entries(states)) {
  test(`state ${name} keeps the design bans`, () => {
    const markup = renderToStaticMarkup(entry.render());
    const words = text(markup);
    for (const rule of BANNED) assert.doesNotMatch(markup, rule);
    assert.doesNotMatch(words, /!/);
    assert.doesNotMatch(words, KEY_CHARS);
  });
}

test('a write is one plain line with Undo', () => {
  const words = text(renderToStaticMarkup(states.wrote!.render()));
  assert.match(words, /New section Soccer\. Undo/);
});

test('send shows a card that waits, with what cannot be undone', () => {
  const words = text(renderToStaticMarkup(states.send!.render()));
  assert.match(words, /Reply to Jordan Park/);
  assert.match(words, /Can't be undone/);
  assert.match(words, /Not now/);
});

test('a refused write says why with Retry', () => {
  const words = text(renderToStaticMarkup(states.refused!.render()));
  assert.match(words, /Couldn't add rule Receipts\. .* Retry/);
});
