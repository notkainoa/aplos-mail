import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { jobFor } from '../../src/ai/jobs';
import { JOB_SECTION, type Treatment } from '../../src/ai/record';
import { canonicalChord, checkKeys, checkThemeContrast } from '../../src/blocks/check';
import { BLOCK_EXTENSION, BLOCK_FOLDERS, BLOCK_NAME, HOME_FILE } from '../../src/blocks/folders';
import type {
  HomeOrder,
  KeysBlock,
  Match,
  SectionBlock,
  SettingsBlockKind,
  ThemeBlock,
  TreatmentBlock,
} from '../../src/blocks/types';
import type { LaneInput } from '../../src/ports/content';
import { JOBS, loadJobCases, loadOriginalCases, type Job, type JobCase } from '../ai/jobs-corpus';
import { loadSchema, validate } from './mini-schema';
import { ASK_COMMANDS } from '../../../../apps/desktop/src/renderer/commands/catalog/ask';
import { CALENDAR_COMMANDS } from '../../../../apps/desktop/src/renderer/commands/catalog/calendar';
import { COMPOSE_COMMANDS } from '../../../../apps/desktop/src/renderer/commands/catalog/compose';
import { CONTROLS } from '../../../../apps/desktop/src/renderer/commands/catalog/controls';
import { GLOBAL_COMMANDS } from '../../../../apps/desktop/src/renderer/commands/catalog/global';
import { LIST_COMMANDS } from '../../../../apps/desktop/src/renderer/commands/catalog/list';
import { READER_COMMANDS } from '../../../../apps/desktop/src/renderer/commands/catalog/reader';
import { SEARCH_COMMANDS } from '../../../../apps/desktop/src/renderer/commands/catalog/search';

const DEFAULTS = join(import.meta.dirname, '..', '..', 'src', 'blocks', 'defaults');
const KINDS: readonly SettingsBlockKind[] = ['section', 'treatment', 'rule', 'theme', 'keys'];

const readJson = <T>(path: string) => JSON.parse(readFileSync(join(DEFAULTS, path), 'utf8')) as T;

function namesIn(kind: SettingsBlockKind) {
  const folder = join(DEFAULTS, BLOCK_FOLDERS[kind]);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).map(file => file.slice(0, -BLOCK_EXTENSION.length));
}

function blocksOf<T>(kind: SettingsBlockKind) {
  const read = (name: string) => readJson<T>(`${BLOCK_FOLDERS[kind]}${name}${BLOCK_EXTENSION}`);
  return new Map(namesIn(kind).map(name => [name, read(name)]));
}

const sections = blocksOf<SectionBlock>('section');
const treatments = blocksOf<TreatmentBlock>('treatment');
const home = readJson<HomeOrder>(HOME_FILE);

test('every default file sits in its kind folder, is named like a block and passes its schema', () => {
  const used = KINDS.filter(kind => namesIn(kind).length > 0).map(kind => BLOCK_FOLDERS[kind]);
  const entries = readdirSync(DEFAULTS).filter(entry => entry !== HOME_FILE);
  assert.deepEqual(entries.map(entry => `${entry}/`).sort(), [...used].sort());
  for (const kind of KINDS) {
    const folder = join(DEFAULTS, BLOCK_FOLDERS[kind]);
    for (const file of existsSync(folder) ? readdirSync(folder) : []) {
      assert.ok(file.endsWith(BLOCK_EXTENSION), file);
      assert.match(file.slice(0, -BLOCK_EXTENSION.length), BLOCK_NAME);
      const body = readJson<unknown>(`${BLOCK_FOLDERS[kind]}${file}`);
      assert.deepEqual(validate(loadSchema(`${kind}.schema.json`), body), [], `${kind}/${file}`);
    }
  }
  assert.deepEqual(validate(loadSchema('home.schema.json'), home), [], HOME_FILE);
});

test('our blocks choose mail by fixed fields only (Part 3 item 12)', () => {
  for (const [name, block] of [...sections, ...treatments])
    assert.equal(block.match.topic, undefined, name);
});

const SIDEBAR = ['newsletters', 'records', 'everythingElse'];

test('Home and the sidebar are the Part 2 sections, each with its title', () => {
  assert.deepEqual(home.sections, ['needsYou', 'updates', 'newPeople', 'waitingOn']);
  const titles = Object.fromEntries([...sections].map(([name, s]) => [name, s.title]));
  assert.deepEqual(titles, {
    needsYou: 'Needs you',
    updates: 'Updates',
    newPeople: 'New people',
    waitingOn: 'Waiting on',
    newsletters: 'Newsletters',
    records: 'Receipts and records',
    everythingElse: 'Everything else',
  });
  const sidebar = [...sections.keys()].filter(name => !home.sections.includes(name));
  assert.deepEqual(sidebar.sort(), [...SIDEBAR].sort());
  const notWaiting: readonly Job[] = ['ask', 'newPerson'];
  for (const job of JOBS) {
    const match = notWaiting.includes(job) ? { job, awaitingReply: false } : { job };
    assert.deepEqual(sections.get(JOB_SECTION[job])?.match, match, job);
  }
});

test('each job has its Part 1 item 3 treatment, and the first briefs name the Part 2 facts', () => {
  const byJob = Object.fromEntries(
    [...treatments.values()].filter(t => t.match.job).map(t => [String(t.match.job), t.shape]),
  );
  assert.deepEqual(byJob, {
    ask: 'brief',
    update: 'line',
    read: 'full',
    newPerson: 'full',
    record: 'hidden',
    other: 'hidden',
  });
  const byKind = Object.fromEntries(
    [...treatments.values()]
      .filter(t => t.match.kind)
      .map(t => [String(t.match.kind), t.shape === 'brief' ? t.facts : t.shape]),
  );
  assert.deepEqual(byKind, {
    shipping: ['arrival date', 'carrier', 'tracking number'],
    travel: ['date', 'time', 'flight or booking number', 'place'],
    bills: ['amount', 'due date', 'who to pay'],
    'sign-in codes': 'line',
  });
});

/** Paper's colours from tokens.json, resolved the way build-tokens.mjs writes them into tokens.css. */
interface TokenValue {
  mix: string;
  percent: number;
  over: string;
  solid?: boolean;
}
interface Token {
  $value: string | TokenValue;
  $extensions?: { aplos?: { dark?: string | TokenValue } };
}
const paper = JSON.parse(
  readFileSync(join(DEFAULTS, '../../../../../apps/desktop/src/renderer/ui/tokens.json'), 'utf8'),
) as { color: Record<string, Token> };

const hex2 = (n: number) => n.toString(16).padStart(2, '0');
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

function resolved(value: string | TokenValue, night: boolean): string {
  if (value === 'transparent') return '#00000000';
  if (typeof value === 'string' && value.startsWith('{color.'))
    return colour(value.slice('{color.'.length, -1), night);
  if (typeof value === 'string') return value.toLowerCase();
  const base = rgb(resolved(value.mix, night));
  const share = value.percent / 100;
  if (!value.solid) return `#${base.map(hex2).join('')}${hex2(Math.round(share * 255))}`;
  const over = rgb(resolved(value.over, night));
  return `#${base.map((c, i) => hex2(Math.round(c * share + over[i] * (1 - share)))).join('')}`;
}

function colour(name: string, night: boolean): string {
  const token = paper.color[name];
  const dark = token.$extensions?.aplos?.dark;
  return resolved(night && dark !== undefined ? dark : token.$value, night);
}

test('the Paper theme file is tokens.json, light and night, every colour token', () => {
  const themes = blocksOf<ThemeBlock>('theme');
  assert.deepEqual([...themes.keys()], ['paper']);
  const names = Object.keys(paper.color).filter(key => !key.startsWith('$'));
  const expected = (night: boolean) =>
    Object.fromEntries(names.map(name => [`--${name}`, colour(name, night)]));
  const theme = themes.get('paper');
  assert.deepEqual(theme?.light, expected(false));
  assert.deepEqual(theme?.night, expected(true));
  assert.equal(
    theme?.night['--float'],
    '#343538',
    'DESIGN 4.1: --float at night computes to #343538',
  );
});

type CatalogKey = string | { chord: string; phase?: string; contexts?: readonly string[] };
interface CatalogSpec {
  id: string;
  keys: readonly CatalogKey[];
  contexts: readonly string[];
  onlyWhen?: string;
}
const CATALOG: readonly CatalogSpec[] = [
  ...GLOBAL_COMMANDS,
  ...SEARCH_COMMANDS,
  ...LIST_COMMANDS,
  ...READER_COMMANDS,
  ...COMPOSE_COMMANDS,
  ...ASK_COMMANDS,
  ...CALENDAR_COMMANDS,
  ...CONTROLS,
];

/**
 * Every catalog binding not guarded by a condition, written the way the keys check writes chords: one key runs one
 * command (Part 3 item 19).
 */
function catalogBindings() {
  const bindings: Record<string, Record<string, string>> = {};
  for (const spec of CATALOG.filter(s => !s.onlyWhen)) {
    for (const key of spec.keys) {
      const k = typeof key === 'string' ? { chord: key } : key;
      const chord = canonicalChord(`${k.phase === 'hold' ? 'hold ' : ''}${k.chord}`);
      for (const context of k.contexts ?? spec.contexts) {
        bindings[context] ??= {};
        assert.equal(bindings[context][chord], undefined, `${context} ${chord} is bound twice`);
        bindings[context][chord] = spec.id;
      }
    }
  }
  return bindings;
}

test("the default keys file is DESIGN 8's keymap as the command catalog declares it", () => {
  const keys = blocksOf<KeysBlock>('keys');
  assert.deepEqual([...keys.keys()], ['default']);
  const bindings = keys.get('default')?.bindings ?? {};
  assert.deepEqual(bindings, catalogBindings());
  assert.equal(bindings.global?.['meta+k'], 'app.palette');
  assert.equal(bindings.global?.Escape, 'nav.back');
});

/** Facts about one email for the fixed fields; the corpus has no kinds and no topics (AI off). */
interface Facts {
  job: Job;
  kind?: string;
  sender: string;
  accounts: readonly string[];
  labels: readonly string[];
  date: number;
  writtenTo: boolean;
  awaitingReply: boolean;
}

const anyOf = <T>(want: T | readonly T[] | undefined, has: (one: T) => boolean) =>
  want === undefined || (Array.isArray(want) ? want : [want as T]).some(has);
const DAY = 86_400_000;

function senderIs(want: string, address: string) {
  const at = address.toLowerCase();
  const w = want.toLowerCase();
  return w.includes('@') ? at === w : at.endsWith(`@${w}`);
}

/** Every fixed field given must hold (Part 3 item 12); a topic is ignored, as with AI off. */
function matches(match: Match, facts: Facts, now: number) {
  const age = now - facts.date;
  return (
    anyOf(match.job, job => job === facts.job) &&
    anyOf(match.kind, kind => kind === facts.kind) &&
    anyOf(match.sender, sender => senderIs(sender, facts.sender)) &&
    anyOf(match.account, account => facts.accounts.includes(account)) &&
    anyOf(match.label, label => facts.labels.includes(label)) &&
    (match.date?.newerThanDays === undefined || age < match.date.newerThanDays * DAY) &&
    (match.date?.olderThanDays === undefined || age > match.date.olderThanDays * DAY) &&
    (match.writtenTo === undefined || match.writtenTo === facts.writtenTo) &&
    (match.awaitingReply === undefined || match.awaitingReply === facts.awaitingReply)
  );
}

/**
 * A minimal first-match placement until the resolver lands: Home's order first (item 23), then the other sections by
 * name. Needs you and New people leave out mail awaiting a reply, so it reaches Waiting on after them.
 */
function place(facts: Facts, now: number) {
  const rest = [...sections.keys()].filter(name => !home.sections.includes(name)).sort();
  return [...home.sections, ...rest].find(name => {
    const section = sections.get(name);
    return section !== undefined && matches(section.match, facts, now);
  });
}

/** A corpus case is a thread's newest inbound message with no workflow, so it is never awaiting a reply. */
function factsOf(input: LaneInput): Facts {
  const { message } = input;
  return {
    job: jobFor(input).job,
    sender: message.from?.address ?? '',
    accounts: input.self,
    labels: message.roles,
    date: message.date,
    writtenTo: input.userReplied,
    awaitingReply: false,
  };
}

interface Score {
  correct: number;
  total: number;
}
type Baseline = Record<'original' | 'full', Record<Job | 'overall', Score>>;
const baseline = JSON.parse(
  readFileSync(join(import.meta.dirname, '../ai/jobs-corpus/baseline.json'), 'utf8'),
) as Baseline;

function placed(cases: readonly JobCase[]) {
  const now = Math.max(...cases.map(c => c.input.message.date)) + DAY;
  return cases.map(c => ({
    c,
    today: JOB_SECTION[jobFor(c.input).job],
    ours: place(factsOf(c.input), now),
  }));
}

test("on Job 2's corpus our sections place every case where jobFor's job puts it today, and no worse", () => {
  for (const [partition, cases] of [
    ['original', loadOriginalCases()],
    ['full', loadJobCases()],
  ] as const) {
    const rows = placed(cases);
    for (const row of rows) assert.equal(row.ours, row.today, `${partition} ${row.c.id}`);
    for (const job of [...JOBS, 'overall'] as const) {
      const group = rows.filter(row => job === 'overall' || row.c.job === job);
      const correct = group.filter(row => row.ours === JOB_SECTION[row.c.job]).length;
      const was = baseline[partition][job];
      assert.ok(
        correct * was.total >= was.correct * group.length,
        `${partition}/${job}: ${correct}/${group.length} is below ${was.correct}/${was.total}`,
      );
    }
  }
});

test('the treatment that shows more wins between ours, so a clash lands on the visible side (item 24)', () => {
  const order: readonly Treatment[] = ['hidden', 'line', 'brief', 'full'];
  const shapeFor = (facts: Facts) =>
    [...treatments.values()]
      .filter(t => matches(t.match, facts, facts.date))
      .map(t => t.shape)
      .sort((a, b) => order.indexOf(b) - order.indexOf(a))[0];
  const facts = (job: Job, kind?: string): Facts => ({
    job,
    kind,
    sender: 'notices@shop.example',
    accounts: ['me@home.example'],
    labels: [],
    date: 0,
    writtenTo: false,
    awaitingReply: false,
  });
  assert.equal(shapeFor(facts('update', 'shipping')), 'brief');
  assert.equal(shapeFor(facts('other', 'sign-in codes')), 'line');
  assert.equal(shapeFor(facts('record', 'bills')), 'brief');
  assert.equal(shapeFor(facts('read')), 'full');
});

test('Waiting on takes the mail you sent that nobody has answered, whatever its job', () => {
  const waitingOn = sections.get('waitingOn');
  assert.deepEqual(waitingOn?.match, { awaitingReply: true });
  for (const job of JOBS) {
    const facts: Facts = {
      job,
      sender: 'friend@home.example',
      accounts: ['me@home.example'],
      labels: [],
      date: 0,
      writtenTo: true,
      awaitingReply: true,
    };
    assert.ok(waitingOn && matches(waitingOn.match, facts, 0), job);
    assert.ok(!matches(waitingOn?.match ?? {}, { ...facts, awaitingReply: false }, 0), job);
  }
});

test('a conversation awaiting your reply lands in Waiting on, not in Needs you or New people', () => {
  const facts = (job: Job, awaitingReply: boolean): Facts => ({
    job,
    sender: 'friend@home.example',
    accounts: ['me@home.example'],
    labels: [],
    date: 0,
    writtenTo: true,
    awaitingReply,
  });
  assert.equal(place(facts('ask', true), 0), 'waitingOn');
  assert.equal(place(facts('ask', false), 0), 'needsYou');
  assert.equal(place(facts('newPerson', true), 0), 'waitingOn');
  assert.equal(place(facts('newPerson', false), 0), 'newPeople');
  assert.equal(place(facts('update', true), 0), 'updates');
});

test('Paper passes the theme contrast check in light and night', () => {
  const paperTheme = blocksOf<ThemeBlock>('theme').get('paper');
  assert.ok(paperTheme);
  assert.deepEqual(checkThemeContrast(paperTheme).reasons, []);
});

test('the default keys file passes the keys check with no issues and keeps every binding', () => {
  const defaultKeys = blocksOf<KeysBlock>('keys').get('default');
  assert.ok(defaultKeys);
  const result = checkKeys(defaultKeys);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.bindings, defaultKeys.bindings);
});
