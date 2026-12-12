/** Render checks for the sidebar agent (renderToStaticMarkup, no DOM): the Undo line, the card, and the design bans. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { nextAgent, powerLine, writeCopy } from './lines';
import { states } from './preview/states';
import { powerOf } from './power';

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

test('the agent picker marks the agent in use, and ← → move along it and wrap', () => {
  const markup = renderToStaticMarkup(states.wrote!.render());
  assert.match(markup, /role="radiogroup" aria-label="Agent"/);
  assert.match(markup, /aria-checked="true"[^>]*>Claude Code</);
  assert.equal(nextAgent('claudeCode', 1), 'codex');
  assert.equal(nextAgent('codex', 1), 'aplos');
  assert.equal(nextAgent('aplos', -1), 'codex');
});

test("the dock's agent comes from settings: your pick, or Aplos's on the Ask model", () => {
  const base = { ai: { features: { ask: { provider: 'groq', model: 'm' } } } };
  const pick = (agent?: string) =>
    powerOf({ ...base, ai: { ...base.ai, ...(agent ? { agent } : {}) } } as never);
  assert.deepEqual(pick(), { kind: 'aplos', provider: 'groq', model: 'm' });
  assert.deepEqual(pick('codex'), { kind: 'codex' });
  assert.equal(powerOf(undefined), null);
});

test('with no AI key the power line says so and points at Settings or the other agents', () => {
  const aplos = { kind: 'aplos', provider: 'groq', model: 'm' } as const;
  assert.equal(powerLine(aplos), 'Using Aplos with your groq key · m');
  assert.equal(
    powerLine(aplos, true),
    "Aplos's agent needs an AI key. Add one in Settings → AI, or pick Claude Code or Codex.",
  );
  assert.equal(powerLine({ kind: 'codex' }, true), 'Using your Codex');
});

test('a settings card says what the block really does, above Apply, whatever its title says', () => {
  const words = text(renderToStaticMarkup(states.confirm!.render()));
  assert.match(words, /Add section Soccer .*shows mail from coach@league\.example.* Apply/);
  const copy = writeCopy({ kind: 'section', name: 'soccer', title: 'Soccer', change: 'create' }, [
    'Section "Soccer": shows mail from bank.example',
  ]);
  assert.match(copy.consequence, /^Section "Soccer": shows mail from bank\.example\./);
});

test('the sidebar agent dock omits the dead Ask | Today tablist and tabpanel roles', () => {
  const markup = renderToStaticMarkup(states.wrote!.render());
  assert.doesNotMatch(markup, /role="tablist"/);
  assert.doesNotMatch(markup, /role="tab"/);
  assert.doesNotMatch(markup, /role="tabpanel"/);
  assert.doesNotMatch(markup, />Today</);
  assert.match(markup, /data-single-tab="true"/);
  assert.match(markup, /aria-label="Close"/);
});
