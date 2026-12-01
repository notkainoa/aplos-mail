/**
 * A small JSON Schema checker for the keywords the block schemas use, so the tests need no validator library (the
 * repo has none of its own; ajv is only a transitive dependency). `SUPPORTED` lists every keyword it understands;
 * a test fails if a schema uses any other, so a keyword can never be silently ignored.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SCHEMAS_DIR = join(import.meta.dirname, '..', '..', 'src', 'blocks', 'schemas');

export type Schema = { [keyword: string]: unknown };

const ANNOTATIONS = ['$schema', '$id', 'title', 'description', '$defs'];
const CHECKS = [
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
export const SUPPORTED = new Set([...ANNOTATIONS, ...CHECKS]);

export function loadSchema(file: string): Schema {
  return JSON.parse(readFileSync(join(SCHEMAS_DIR, file), 'utf8')) as Schema;
}

interface Scope {
  root: Schema;
  errors: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function typeOk(type: unknown, v: unknown) {
  if (type === 'object') return isObject(v);
  if (type === 'array') return Array.isArray(v);
  if (type === 'integer') return Number.isInteger(v);
  if (type === 'number') return typeof v === 'number';
  return typeof v === type;
}

function resolve(ref: string, scope: Scope): [Schema, Schema] {
  if (ref.startsWith('#/')) {
    const node = ref
      .slice(2)
      .split('/')
      .reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], scope.root);
    return [node as Schema, scope.root];
  }
  const root = loadSchema(ref);
  return [root, root];
}

function checkObject(s: Schema, v: Record<string, unknown>, path: string, scope: Scope) {
  const props = (s.properties ?? {}) as Record<string, Schema>;
  for (const key of (s.required ?? []) as string[]) {
    if (!(key in v)) scope.errors.push(`${path}: missing ${key}`);
  }
  for (const [key, value] of Object.entries(v)) {
    if (s.propertyNames) walk(s.propertyNames as Schema, key, `${path}.${key} (name)`, scope);
    if (key in props) walk(props[key], value, `${path}.${key}`, scope);
    else if (s.additionalProperties === false) scope.errors.push(`${path}: unknown ${key}`);
    else if (isObject(s.additionalProperties))
      walk(s.additionalProperties, value, `${path}.${key}`, scope);
  }
}

function checkArray(s: Schema, v: unknown[], path: string, scope: Scope) {
  if (typeof s.minItems === 'number' && v.length < s.minItems)
    scope.errors.push(`${path}: too few`);
  if (s.uniqueItems && new Set(v.map(item => JSON.stringify(item))).size !== v.length)
    scope.errors.push(`${path}: repeated item`);
  if (s.items) v.forEach((item, i) => walk(s.items as Schema, item, `${path}[${i}]`, scope));
}

function checkScalar(s: Schema, v: unknown, path: string, scope: Scope) {
  if (typeof v === 'string') {
    if (typeof s.minLength === 'number' && v.length < s.minLength)
      scope.errors.push(`${path}: too short`);
    if (typeof s.maxLength === 'number' && v.length > s.maxLength)
      scope.errors.push(`${path}: too long`);
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v))
      scope.errors.push(`${path}: does not match ${s.pattern}`);
  }
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) scope.errors.push(`${path}: too small`);
    if (typeof s.maximum === 'number' && v > s.maximum) scope.errors.push(`${path}: too large`);
  }
}

function checkOneOf(branches: Schema[], v: unknown, path: string, scope: Scope) {
  const passing = branches.filter(branch => validate(branch, v, scope.root).length === 0);
  if (passing.length !== 1) scope.errors.push(`${path}: matches ${passing.length} of oneOf`);
}

function walk(s: Schema, v: unknown, path: string, scope: Scope) {
  if (typeof s.$ref === 'string') {
    const [target, root] = resolve(s.$ref, scope);
    scope.errors.push(...validate(target, v, root, path));
  }
  if (s.type !== undefined && !typeOk(s.type, v)) {
    scope.errors.push(`${path}: not ${String(s.type)}`);
    return;
  }
  if ('const' in s && s.const !== v) scope.errors.push(`${path}: not ${String(s.const)}`);
  if (Array.isArray(s.enum) && !s.enum.includes(v)) scope.errors.push(`${path}: not in enum`);
  if (Array.isArray(s.oneOf)) checkOneOf(s.oneOf as Schema[], v, path, scope);
  if (isObject(v)) checkObject(s, v, path, scope);
  else if (Array.isArray(v)) checkArray(s, v, path, scope);
  else checkScalar(s, v, path, scope);
}

/** The problems with `value` against `schema`, empty when it is valid. */
export function validate(schema: Schema, value: unknown, root = schema, path = '$'): string[] {
  const scope: Scope = { root, errors: [] };
  walk(schema, value, path, scope);
  return scope.errors;
}

/** Every keyword used anywhere in a schema (property names under `properties` and `$defs` are not keywords). */
export function keywords(schema: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) schema.forEach(item => keywords(item, found));
  if (!isObject(schema)) return found;
  for (const [key, value] of Object.entries(schema)) {
    found.add(key);
    const named = key === 'properties' || key === '$defs';
    if (named && isObject(value)) Object.values(value).forEach(sub => keywords(sub, found));
    else if (key !== 'enum' && key !== 'const') keywords(value, found);
  }
  return found;
}
