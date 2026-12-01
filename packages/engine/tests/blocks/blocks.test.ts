import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { Job } from '../../src/ai/jobs';
import type { Treatment } from '../../src/ai/record';
import { BLOCK_FOLDERS, BLOCK_NAME, HISTORY_FOLDER, HOME_FILE } from '../../src/blocks/folders';
import type {
  BlockBodies,
  BlockFileKind,
  BlockKind,
  ColourToken,
  HomeOrder,
  KeyContext,
  KeysBlock,
  Match,
  RuleActionName,
  RuleBlock,
  SectionBlock,
  ThemeBlock,
  TreatmentBlock,
} from '../../src/blocks/types';
import { keywords, loadSchema, SCHEMAS_DIR, SUPPORTED, validate, type Schema } from './mini-schema';

const schemaFor = (kind: BlockFileKind) => loadSchema(`${kind}.schema.json`);
const ok = (kind: BlockFileKind, value: unknown) => validate(schemaFor(kind), value);
const keysOf = <K extends string>(all: Record<K, true>) => Object.keys(all).sort();

const ITEM_21 = {
  match: { kind: 'shipping' },
  shape: 'brief',
  facts: ['arrival date', 'carrier', 'tracking number'],
} satisfies TreatmentBlock;

test('the item 21 example is a valid treatment', () => {
  assert.deepEqual(ok('treatment', ITEM_21), []);
});

test('a rule that sends is not valid', () => {
  // @ts-expect-error a rule has undoable actions only
  const sends: RuleBlock = { match: { job: 'ask' }, actions: [{ do: 'send' }] };
  assert.notDeepEqual(ok('rule', sends), []);
});

test('a theme with a layout token is not valid', () => {
  // @ts-expect-error a theme sets colour tokens only
  const layout: ThemeBlock = { light: { '--ink': '#000000', '--space-2': '#000000' }, night: {} };
  assert.notDeepEqual(ok('theme', layout), []);
});

const VALID: { [K in BlockFileKind]: readonly BlockBodies[K][] } = {
  section: [
    { title: 'Needs you', match: { job: 'ask' } },
    { match: { job: ['update', 'record'], writtenTo: true, date: { newerThanDays: 14 } } },
    { $schema: '../schemas/section.schema.json', match: { topic: "my kid's soccer team" } },
    { title: 'Waiting on', match: { awaitingReply: true } },
    { match: {} },
  ],
  treatment: [
    ITEM_21,
    { match: { sender: 'shop.example' }, shape: 'line' },
    { match: { account: 'me@mail.example', label: ['Receipts', 'Travel'] }, shape: 'hidden' },
  ],
  rule: [
    { match: { sender: 'news@shop.example' }, actions: [{ do: 'archive' }] },
    {
      match: { kind: 'receipt' },
      actions: [{ do: 'label', label: 'Receipts' }, { do: 'markRead' }, { do: 'snooze', days: 3 }],
    },
    { match: { job: 'ask', writtenTo: true }, actions: [{ do: 'pin' }, { do: 'notify' }] },
  ],
  theme: [
    { light: { '--accent': '#0b5394', '--line': '#1d1e2117' }, night: { '--accent': '#88aee0' } },
    { light: {}, night: { '--shell': '#000' } },
  ],
  keys: [
    { bindings: { list: { e: 'mail.done', r: 'mail.reply', 'hold r': 'mail.dictateReply' } } },
    { bindings: { global: { 'meta+k': 'app.palette' }, reader: { ArrowDown: 'reader.next' } } },
  ],
  home: [{ sections: ['needsYou', 'updates', 'newPeople', 'soccer-team'] }, { sections: [] }],
};

test('every valid sample of every kind passes its schema', () => {
  for (const kind of Object.keys(VALID) as BlockFileKind[]) {
    for (const sample of VALID[kind])
      assert.deepEqual(ok(kind, sample), [], JSON.stringify(sample));
  }
});

/* Each sample is a type error (the `@ts-expect-error` would fail typecheck otherwise) and fails its schema. */
const INVALID: [BlockFileKind, unknown][] = [
  // @ts-expect-error no such job
  ['section', { match: { job: 'urgent' } } satisfies SectionBlock],
  // @ts-expect-error no such fixed field
  ['section', { match: { subject: 'hello' } } satisfies SectionBlock],
  // @ts-expect-error a section needs a match
  ['section', { title: 'Soccer' } satisfies SectionBlock],
  // @ts-expect-error writtenTo is yes or no
  ['section', { match: { writtenTo: 'yes' } } satisfies SectionBlock],
  // @ts-expect-error awaitingReply is yes or no
  ['section', { match: { awaitingReply: 1 } } satisfies SectionBlock],
  // @ts-expect-error a brief lists its facts
  ['treatment', { match: { kind: 'shipping' }, shape: 'brief' } satisfies TreatmentBlock],
  // @ts-expect-error only a brief has facts
  ['treatment', { match: {}, shape: 'line', facts: ['carrier'] } satisfies TreatmentBlock],
  // @ts-expect-error no such shape
  ['treatment', { match: {}, shape: 'summary' } satisfies TreatmentBlock],
  // @ts-expect-error deleting cannot be undone
  ['rule', { match: {}, actions: [{ do: 'delete' }] } satisfies RuleBlock],
  // @ts-expect-error forwarding cannot be undone
  ['rule', { match: {}, actions: [{ do: 'forward' }] } satisfies RuleBlock],
  // @ts-expect-error a label action names its label
  ['rule', { match: {}, actions: [{ do: 'label' }] } satisfies RuleBlock],
  // @ts-expect-error a theme covers light and night
  ['theme', { light: { '--ink': '#000000' } } satisfies ThemeBlock],
  // @ts-expect-error no such context
  ['keys', { bindings: { inbox: { e: 'mail.done' } } } satisfies KeysBlock],
  // @ts-expect-error keys live under bindings
  ['keys', { list: { e: 'mail.done' } } satisfies KeysBlock],
  // @ts-expect-error home lists section names
  ['home', { sections: 'needsYou' } satisfies HomeOrder],
  // @ts-expect-error a block file has no other fields
  ['home', { sections: [], order: 'auto' } satisfies HomeOrder],
];

test('every type error among the samples is a schema error too', () => {
  for (const [kind, sample] of INVALID) {
    assert.notDeepEqual(ok(kind, sample), [], JSON.stringify(sample));
  }
});

test('schema-only limits the types cannot spell', () => {
  const brief = { ...ITEM_21, facts: [] } satisfies TreatmentBlock;
  const rule = { match: {}, actions: [] } satisfies RuleBlock;
  const theme = { light: { '--ink': '#12' }, night: {} } satisfies ThemeBlock;
  const keys = {
    bindings: { list: { 'E E': 'mail.done', e: 'done', 'hold ': 'mail.reply' } },
  } satisfies KeysBlock;
  const home = { sections: ['needsYou', 'needsYou', '.history'] } satisfies HomeOrder;
  const match = { date: { newerThanDays: 1.5 } } satisfies Match;
  assert.notDeepEqual(ok('treatment', brief), []);
  assert.notDeepEqual(ok('rule', rule), []);
  assert.notDeepEqual(ok('theme', theme), []);
  assert.equal(ok('keys', keys).length, 3);
  assert.equal(ok('home', home).length, 2);
  assert.notDeepEqual(ok('section', { match }), []);
});

const JOBS: Record<Job, true> = {
  ask: true,
  update: true,
  read: true,
  newPerson: true,
  record: true,
  other: true,
};
const TREATMENTS: Record<Treatment, true> = { line: true, brief: true, full: true, hidden: true };
const ACTIONS: Record<RuleActionName, true> = {
  archive: true,
  label: true,
  markRead: true,
  snooze: true,
  pin: true,
  notify: true,
};
const FILE_KINDS: Record<BlockFileKind, true> = {
  section: true,
  treatment: true,
  rule: true,
  theme: true,
  keys: true,
  home: true,
};

const MATCH_FIELDS: Record<keyof Match, true> = {
  job: true,
  kind: true,
  sender: true,
  account: true,
  label: true,
  date: true,
  writtenTo: true,
  awaitingReply: true,
  topic: true,
};

const at = (schema: Schema, ...path: string[]) =>
  path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], schema) as Schema;
const branches = (schema: Schema) => schema.oneOf as Schema[];

test('the schemas list the same names as the types', () => {
  const job = at(loadSchema('match.schema.json'), 'properties', 'job');
  assert.deepEqual([...(branches(job)[0].enum as string[])].sort(), keysOf(JOBS));
  const shapes = branches(schemaFor('treatment')).flatMap(b => {
    const shape = at(b, 'properties', 'shape');
    return (shape.enum as string[] | undefined) ?? [shape.const as string];
  });
  assert.deepEqual(shapes.sort(), keysOf(TREATMENTS));
  const actions = branches(at(schemaFor('rule'), 'properties', 'actions', 'items'));
  const names = actions.map(a => at(a, 'properties', 'do').const as string);
  assert.deepEqual(names.sort(), keysOf(ACTIONS));
  assert.deepEqual(
    Object.keys(at(loadSchema('match.schema.json'), 'properties')).sort(),
    keysOf(MATCH_FIELDS),
  );
  const files = readdirSync(SCHEMAS_DIR).filter(f => f !== 'match.schema.json');
  assert.deepEqual(files.map(f => f.replace('.schema.json', '')).sort(), keysOf(FILE_KINDS));
});

const TOKENS: Record<ColourToken, true> = {
  '--shell': true,
  '--canvas': true,
  '--paper': true,
  '--float': true,
  '--raised': true,
  '--sunken': true,
  '--keycap': true,
  '--keycap-ink': true,
  '--ink': true,
  '--ink-2': true,
  '--dim': true,
  '--dim-on-float': true,
  '--dim-inactive': true,
  '--faint': true,
  '--line': true,
  '--line-strong': true,
  '--control-edge': true,
  '--accent': true,
  '--accent-ink': true,
  '--accent-wash': true,
  '--hill': true,
  '--dusk': true,
  '--stamp': true,
  '--stamp-ink': true,
  '--stamp-tint': true,
  '--fill-ink': true,
  '--hover': true,
  '--press': true,
  '--puck': true,
  '--today-tint': true,
  '--selection': true,
  '--scrim': true,
  '--shadow-ink': true,
  '--sheen': true,
};
const CONTEXTS: Record<KeyContext, true> = {
  global: true,
  search: true,
  list: true,
  home: true,
  oneByOne: true,
  done: true,
  reader: true,
  compose: true,
  ask: true,
  calendar: true,
  palette: true,
  menu: true,
  datePicker: true,
  dialog: true,
  sheet: true,
  lowImportance: true,
  onboarding: true,
  firstSync: true,
  drill: true,
  settings: true,
};

const desktop = (file: string) =>
  readFileSync(join(SCHEMAS_DIR, '../../../../../apps/desktop/src/renderer', file), 'utf8');

test("the theme's tokens are Paper's colour tokens, and the keys' contexts the registry's", () => {
  const themed = Object.keys(at(schemaFor('theme'), '$defs', 'colours', 'properties'));
  assert.deepEqual(themed.sort(), keysOf(TOKENS));
  const paper = JSON.parse(desktop('ui/tokens.json')) as { color: Record<string, unknown> };
  const colours = Object.keys(paper.color).filter(k => !k.startsWith('$'));
  assert.deepEqual(colours.map(k => `--${k}`).sort(), keysOf(TOKENS));
  const contexts = Object.keys(at(schemaFor('keys'), 'properties', 'bindings', 'properties'));
  assert.deepEqual(contexts.sort(), keysOf(CONTEXTS));
  const union = /export type ContextName =([^;]+);/.exec(desktop('commands/types.ts'))?.[1] ?? '';
  assert.deepEqual([...union.matchAll(/'(\w+)'/g)].map(m => m[1]).sort(), keysOf(CONTEXTS));
});

const objects = (node: unknown, found: Schema[] = []): Schema[] => {
  if (Array.isArray(node)) node.forEach(item => objects(item, found));
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return found;
  if ((node as Schema).type === 'object') found.push(node as Schema);
  Object.values(node).forEach(value => objects(value, found));
  return found;
};

test('the schemas use only keywords the checker knows, and every object is closed', () => {
  for (const file of readdirSync(SCHEMAS_DIR)) {
    const schema = loadSchema(file);
    const unknown = [...keywords(schema)].filter(k => !SUPPORTED.has(k));
    assert.deepEqual(unknown, [], file);
    for (const node of objects(schema)) assert.notEqual(node.additionalProperties, undefined, file);
    assert.match(String(schema.$schema), /draft\/2020-12/);
  }
});

test('folders: one per kind, the history folder and the home file', () => {
  const folders: Record<BlockKind, string> = { ...BLOCK_FOLDERS };
  assert.deepEqual(Object.values(folders).sort(), [
    'keys/',
    'panels/',
    'rules/',
    'sections/',
    'themes/',
    'treatments/',
  ]);
  assert.equal(HISTORY_FOLDER, '.history/');
  assert.equal(HOME_FILE, 'home.json');
  assert.ok(BLOCK_NAME.test('needsYou') && BLOCK_NAME.test('soccer-team'));
  assert.ok(!BLOCK_NAME.test('.history') && !BLOCK_NAME.test('a/b') && !BLOCK_NAME.test(''));
  const homePattern = at(schemaFor('home'), 'properties', 'sections', 'items').pattern;
  assert.equal(homePattern, BLOCK_NAME.source);
});
