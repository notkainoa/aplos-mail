import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANNOTATION_KEYWORDS,
  CHECKED_KEYWORDS,
  checkBlock,
  MAX_BLOCK_CHARS,
} from '../../src/blocks/loader/schema-check';
import { BLOCK_SCHEMAS } from '../../src/blocks/loader/schemas';
import type { BlockFileKind } from '../../src/blocks/types';
import { keywords, loadSchema, validate } from './mini-schema';

/** [kind, file text, the plain reason or undefined when valid]. */
const CASES: [BlockFileKind, string, string | undefined][] = [
  ['section', '{ "title": "Needs you", "match": { "job": "ask" } }', undefined],
  [
    'section',
    '{ "match": { "job": ["update", "record"], "date": { "newerThanDays": 14 } } }',
    undefined,
  ],
  ['section', '{ "match": {} }', undefined],
  ['section', '{}', '"match" is missing.'],
  [
    'section',
    '{ "match": { "job": "asks" } }',
    'In match › job: should be one of ask, update, read, newPerson, record, other, or a list of them.',
  ],
  [
    'section',
    '{ "match": { "job": ["ask", "ask"] } }',
    'In match › job: lists the same thing twice.',
  ],
  [
    'section',
    '{ "title": "", "match": {}, "colour": 1 }',
    'In title: should not be empty (and 1 more problem).',
  ],
  [
    'section',
    '{ "match": { "date": { "newerThanDays": 1.5 } } }',
    'In match › date › newerThanDays: should be a whole number.',
  ],
  ['section', '[]', 'Should be a set of settings in { }.'],
  [
    'treatment',
    '{ "match": { "kind": "shipping" }, "shape": "brief", "facts": ["arrival date"] }',
    undefined,
  ],
  ['treatment', '{ "match": {}, "shape": "hidden" }', undefined],
  ['treatment', '{ "match": {}, "shape": "brief" }', '"facts" is missing.'],
  [
    'treatment',
    '{ "match": {}, "shape": "tiny" }',
    'In shape: should be one of brief, line, full, hidden.',
  ],
  ['treatment', '{ "match": {}, "shape": "line", "facts": ["x"] }', '"facts" is not allowed here.'],
  [
    'rule',
    '{ "match": {}, "actions": [{ "do": "label", "label": "Kids" }, { "do": "pin" }] }',
    undefined,
  ],
  [
    'rule',
    '{ "match": {}, "actions": [{ "do": "send" }] }',
    'In actions › item 1 › do: should be one of archive, label, markRead, snooze, pin, notify.',
  ],
  [
    'rule',
    '{ "match": {}, "actions": [{ "do": "snooze", "days": 0 }] }',
    'In actions › item 1 › days: should be at least 1.',
  ],
  ['rule', '{ "match": {}, "actions": [] }', 'In actions: should list at least 1.'],
  ['theme', '{ "light": { "--ink": "#111" }, "night": { "--ink": "#eeeeeeff" } }', undefined],
  [
    'theme',
    '{ "light": { "--ink": "red", "--space-2": "#000" }, "night": {} }',
    'In light › --ink: "red" is not a colour such as #1a2b3c (and 1 more problem).',
  ],
  [
    'keys',
    '{ "bindings": { "list": { "e": "mail.done", "hold r": "reply.dictate" } } }',
    undefined,
  ],
  [
    'keys',
    '{ "bindings": { "list": { "meta+k k": "mail.done" } } }',
    'In bindings › list: "meta+k k" is not a key such as e, meta+k or ArrowDown.',
  ],
  [
    'keys',
    '{ "bindings": { "list": { "e": "Done" } } }',
    'In bindings › list › e: "Done" is not a command such as mail.done.',
  ],
  ['keys', '{ "bindings": { "nowhere": {} } }', 'In bindings: "nowhere" is not allowed here.'],
  ['home', '{ "sections": ["needs-you", "Soccer"] }', undefined],
  [
    'home',
    '{ "sections": ["a b"] }',
    'In sections › item 1: "a b" is not a block name: letters, digits, - and _, up to 64.',
  ],
];

test('checkBlock gives the plain reason for each sample', () => {
  for (const [kind, text, reason] of CASES) {
    const check = checkBlock(kind, text);
    assert.deepEqual(check.ok ? undefined : check.reason, reason, `${kind} ${text}`);
  }
});

test('checkBlock agrees with the schema test checker on every sample', () => {
  for (const [kind, text] of CASES) {
    const valid = validate(loadSchema(`${kind}.schema.json`), JSON.parse(text)).length === 0;
    assert.equal(checkBlock(kind, text).ok, valid, `${kind} ${text}`);
  }
});

test('checkBlock answers the parsed block when it is valid', () => {
  const check = checkBlock('section', '{ "match": { "job": "ask" } }');
  assert.deepEqual(check, { ok: true, block: { match: { job: 'ask' } } });
});

test('checkBlock names text that is not JSON, and a file too large to be a block', () => {
  const broken = checkBlock('section', '{ "match": ');
  assert.equal(broken.ok, false);
  assert.match(broken.ok ? '' : broken.reason, /^This is not valid JSON \(.+\)\.$/);
  const huge = checkBlock('section', `{ "title": "${'x'.repeat(MAX_BLOCK_CHARS)}", "match": {} }`);
  assert.deepEqual(huge, { ok: false, reason: 'This file is too large for a block.' });
});

test('a reason never shows a pattern or a schema keyword', () => {
  for (const [kind, text, reason] of CASES) {
    if (reason === undefined) continue;
    const check = checkBlock(kind, text);
    assert.doesNotMatch(
      check.ok ? '' : check.reason,
      /[\\^$]|\$ref|oneOf|additionalProperties/,
      text,
    );
  }
});

test('the checker understands every keyword the bundled schemas use', () => {
  const known = new Set([...ANNOTATION_KEYWORDS, ...CHECKED_KEYWORDS]);
  for (const [kind, schema] of Object.entries(BLOCK_SCHEMAS)) {
    const unknown = [...keywords(schema)].filter(word => !known.has(word));
    assert.deepEqual(unknown, [], kind);
  }
  assert.deepEqual(
    [...keywords(loadSchema('match.schema.json'))].filter(w => !known.has(w)),
    [],
  );
});

test('the bundled schemas are the published files', () => {
  for (const [kind, schema] of Object.entries(BLOCK_SCHEMAS))
    assert.deepEqual(schema, loadSchema(`${kind}.schema.json`), kind);
});

test('a field named like a JavaScript built-in is still an undeclared field', () => {
  const check = checkBlock('section', '{ "match": {}, "constructor": 1 }');
  assert.equal(check.ok, false);
  assert.match(check.ok ? '' : check.reason, /"constructor" is not allowed here/);
  assert.equal(checkBlock('section', '{ "constructor": {} }').ok, false);
});

test('lengths count characters, so a 200-emoji title fits a 200-character limit', () => {
  const title = (n: number) => JSON.stringify({ title: '🥅'.repeat(n), match: {} });
  assert.equal(checkBlock('section', title(200)).ok, true);
  const over = checkBlock('section', title(201));
  assert.equal(over.ok ? '' : over.reason, 'In title: should be at most 200 characters.');
});

test('a name written twice in one object is named, not silently dropped', () => {
  const keys = '{ "bindings": { "list": { "e": "mail.done", "e": "mail.reply" } } }';
  const check = checkBlock('keys', keys);
  assert.equal(
    check.ok ? '' : check.reason,
    '"e" is written twice in one place, so one would be lost.',
  );
  assert.equal(
    checkBlock(
      'keys',
      '{ "bindings": { "list": { "e": "mail.done" }, "compose": { "e": "mail.done" } } }',
    ).ok,
    true,
  );
  assert.equal(checkBlock('section', '{ "title": "say \\"match\\": 1", "match": {} }').ok, true);
});
