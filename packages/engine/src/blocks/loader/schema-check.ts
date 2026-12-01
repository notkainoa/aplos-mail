/**
 * Checks one block file's text against its kind's published schema (RETHINK.md Part 3 items 15 and 21) with no
 * library and no Node, and says what is wrong in one plain sentence that Settings can list. It understands exactly the
 * keywords in `CHECKED_KEYWORDS` plus the annotations; a test fails if a schema uses any other, so none is silently
 * ignored. Further checks that are not schema rules (theme contrast, a key used twice) belong to the validators.
 */
import type { BlockBodies, BlockFileKind } from '../types';
import { BLOCK_SCHEMAS, SCHEMAS_BY_ID, type Schema } from './schemas';
import { duplicateName } from './duplicate-keys';

export type BlockCheck<K extends BlockFileKind = BlockFileKind> =
  { ok: true; block: BlockBodies[K] } | { ok: false; reason: string };

/** A block file is a few settings; anything bigger is a mistake, not a block. */
export const MAX_BLOCK_CHARS = 64 * 1024;

export const ANNOTATION_KEYWORDS: readonly string[] = [
  '$schema',
  '$id',
  'title',
  'description',
  '$defs',
];
export const CHECKED_KEYWORDS: readonly string[] = [
  '$ref',
  'type',
  'enum',
  'const',
  'properties',
  'required',
  'additionalProperties',
  'propertyNames',
  'items',
  'minItems',
  'uniqueItems',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'oneOf',
];

/** Plain words for the schemas' patterns, so a reason never shows a regular expression. */
const PATTERN_WORDS: Readonly<Record<string, string>> = {
  '^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$': 'a colour such as #1a2b3c',
  '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$': 'a block name: letters, digits, - and _, up to 64',
  '^[a-z][A-Za-z0-9]*(\\.[a-z][A-Za-z0-9]*)+$': 'a command such as mail.done',
  '^(hold )?((ctrl|alt|shift|meta)\\+){0,4}(\\S|[A-Z][A-Za-z0-9]+)$':
    'a key such as e, meta+k or ArrowDown',
};

const TYPE_WORDS: Readonly<Record<string, string>> = {
  object: 'a set of settings in { }',
  array: 'a list in [ ]',
  string: 'text in quotes',
  integer: 'a whole number',
  number: 'a number',
  boolean: 'true or false',
};

interface Problem {
  at: string;
  text: string;
}

interface Scope {
  root: Schema;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const quote = (v: unknown) => JSON.stringify(v);

const child = (at: string, step: string) => (at === '' ? step : `${at} › ${step}`);

const item = (at: string, index: number) => child(at, `item ${index + 1}`);

function typeOk(type: unknown, v: unknown): boolean {
  if (type === 'object') return isObject(v);
  if (type === 'array') return Array.isArray(v);
  if (type === 'integer') return Number.isInteger(v);
  if (type === 'number') return typeof v === 'number';
  return typeof v === type;
}

function resolveRef(ref: string, scope: Scope): [Schema, Scope] {
  if (!ref.startsWith('#/')) {
    const root = SCHEMAS_BY_ID.get(ref);
    if (!root) throw new Error(`unknown schema ${ref}`);
    return [root, { root }];
  }
  let node: unknown = scope.root;
  for (const key of ref.slice(2).split('/')) node = (node as Record<string, unknown>)[key];
  return [node as Schema, scope];
}

function checkObject(
  s: Schema,
  v: Record<string, unknown>,
  at: string,
  scope: Scope,
  out: Problem[],
) {
  const props = (s.properties ?? {}) as Record<string, Schema>;
  for (const key of (s.required ?? []) as string[]) {
    if (!Object.hasOwn(v, key)) out.push({ at, text: `${quote(key)} is missing` });
  }
  for (const [key, value] of Object.entries(v)) {
    if (s.propertyNames) checkName(s.propertyNames as Schema, key, at, scope, out);
    if (Object.hasOwn(props, key)) walk(props[key], value, child(at, key), scope, out);
    else if (s.additionalProperties === false)
      out.push({ at, text: `${quote(key)} is not allowed here` });
    else if (isObject(s.additionalProperties))
      walk(s.additionalProperties, value, child(at, key), scope, out);
  }
}

function checkName(s: Schema, key: string, at: string, scope: Scope, out: Problem[]) {
  const found: Problem[] = [];
  walk(s, key, at, scope, found);
  if (found.length > 0) out.push({ at, text: `${quote(key)} is not ${patternWords(s)}` });
}

function patternWords(s: Schema): string {
  return PATTERN_WORDS[String(s.pattern)] ?? 'in the right form';
}

function checkArray(s: Schema, v: unknown[], at: string, scope: Scope, out: Problem[]) {
  if (typeof s.minItems === 'number' && v.length < s.minItems)
    out.push({ at, text: `should list at least ${s.minItems}` });
  if (s.uniqueItems && new Set(v.map(entry => JSON.stringify(entry))).size !== v.length)
    out.push({ at, text: 'lists the same thing twice' });
  if (s.items) v.forEach((entry, i) => walk(s.items as Schema, entry, item(at, i), scope, out));
}

/** JSON Schema lengths count characters (code points), not UTF-16 units. */
function charCount(v: string): number {
  return [...v].length;
}

function checkString(s: Schema, v: string, at: string, out: Problem[]) {
  const length = charCount(v);
  if (typeof s.minLength === 'number' && length < s.minLength)
    out.push({
      at,
      text:
        s.minLength === 1 ? 'should not be empty' : `should be at least ${s.minLength} characters`,
    });
  if (typeof s.maxLength === 'number' && length > s.maxLength)
    out.push({ at, text: `should be at most ${s.maxLength} characters` });
  if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v))
    out.push({ at, text: `${quote(v)} is not ${patternWords(s)}` });
}

function checkNumber(s: Schema, v: number, at: string, out: Problem[]) {
  if (typeof s.minimum === 'number' && v < s.minimum)
    out.push({ at, text: `should be at least ${s.minimum}` });
  if (typeof s.maximum === 'number' && v > s.maximum)
    out.push({ at, text: `should be at most ${s.maximum}` });
}

/** The values a branch allows for `key` through `const` or `enum`, or undefined if it does not pin one. */
function pinned(branch: Schema, key: string): unknown[] | undefined {
  const prop = (branch.properties as Record<string, Schema> | undefined)?.[key];
  if (!prop) return undefined;
  if ('const' in prop) return [prop.const];
  return Array.isArray(prop.enum) ? prop.enum : undefined;
}

/** A property every branch pins to its own values, such as a rule action's `do` or a treatment's `shape`. */
function discriminator(branches: Schema[]): string | undefined {
  const first = branches[0]?.properties as Record<string, Schema> | undefined;
  return Object.keys(first ?? {}).find(key => branches.every(branch => pinned(branch, key)));
}

function branchWords(branch: Schema): string {
  if (Array.isArray(branch.enum)) return `one of ${branch.enum.join(', ')}`;
  if (branch.type === 'array' && isObject(branch.items) && Array.isArray(branch.items.enum))
    return 'a list of them';
  return TYPE_WORDS[String(branch.type)] ?? 'something else';
}

function checkOneOf(branches: Schema[], v: unknown, at: string, scope: Scope, out: Problem[]) {
  const results = branches.map(branch => {
    const found: Problem[] = [];
    walk(branch, v, at, scope, found);
    return found;
  });
  const passing = results.filter(found => found.length === 0).length;
  if (passing === 1) return;
  if (passing > 1) {
    out.push({ at, text: 'fits more than one form, so its meaning is unclear' });
    return;
  }
  const key = isObject(v) ? discriminator(branches) : undefined;
  if (key !== undefined && isObject(v)) {
    const index = branches.findIndex(branch => pinned(branch, key)?.includes(v[key]));
    if (index >= 0) out.push(...results[index]);
    else {
      const allowed = branches.flatMap(branch => pinned(branch, key) ?? []);
      out.push({ at: child(at, key), text: `should be one of ${allowed.join(', ')}` });
    }
    return;
  }
  const fitting = results.filter(
    (_, i) => branches[i].type !== undefined && typeOk(branches[i].type, v),
  );
  if (fitting.length > 0) {
    out.push(...fitting.reduce((best, found) => (found.length < best.length ? found : best)));
    return;
  }
  out.push({ at, text: `should be ${branches.map(branchWords).join(', or ')}` });
}

function walk(s: Schema, v: unknown, at: string, scope: Scope, out: Problem[]) {
  if (typeof s.$ref === 'string') {
    const [target, next] = resolveRef(s.$ref, scope);
    walk(target, v, at, next, out);
  }
  if (s.type !== undefined && !typeOk(s.type, v)) {
    out.push({ at, text: `should be ${TYPE_WORDS[String(s.type)] ?? String(s.type)}` });
    return;
  }
  if ('const' in s && s.const !== v) out.push({ at, text: `should be ${quote(s.const)}` });
  if (Array.isArray(s.enum) && !s.enum.includes(v))
    out.push({ at, text: `should be one of ${s.enum.join(', ')}` });
  if (Array.isArray(s.oneOf)) checkOneOf(s.oneOf as Schema[], v, at, scope, out);
  if (isObject(v)) checkObject(s, v, at, scope, out);
  else if (Array.isArray(v)) checkArray(s, v, at, scope, out);
  else if (typeof v === 'string') checkString(s, v, at, out);
  else if (typeof v === 'number') checkNumber(s, v, at, out);
}

/** Every problem with `value` against `schema` in plain words, without a full stop; empty when it is valid. */
export function schemaProblems(schema: Schema, value: unknown): string[] {
  const out: Problem[] = [];
  walk(schema, value, '', { root: schema }, out);
  return out.map(p => (p.at === '' ? capitalised(p.text) : `In ${p.at}: ${p.text}`));
}

function capitalised(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function parse(json: string): { value: unknown } | { reason: string } {
  try {
    return { value: JSON.parse(json) as unknown };
  } catch (error) {
    const detail = error instanceof Error ? ` (${error.message})` : '';
    return { reason: `This is not valid JSON${detail}.` };
  }
}

/**
 * Checks one block file's text: valid JSON, then its kind's schema. The reason is the first problem in plain words,
 * with a count of any others. A block's name comes from its file name, so it is not checked here.
 */
export function checkBlock<K extends BlockFileKind>(kind: K, json: string): BlockCheck<K> {
  if (json.length > MAX_BLOCK_CHARS)
    return { ok: false, reason: 'This file is too large for a block.' };
  const parsed = parse(json);
  if ('reason' in parsed) return { ok: false, reason: parsed.reason };
  const twice = duplicateName(json);
  if (twice !== undefined)
    return {
      ok: false,
      reason: `${quote(twice)} is written twice in one place, so one would be lost.`,
    };
  const problems = schemaProblems(BLOCK_SCHEMAS[kind], parsed.value);
  if (problems.length === 0) return { ok: true, block: parsed.value as BlockBodies[K] };
  const more = problems.length - 1;
  const tail = more === 0 ? '' : ` (and ${more} more ${more === 1 ? 'problem' : 'problems'})`;
  return { ok: false, reason: `${problems[0]}${tail}.` };
}
