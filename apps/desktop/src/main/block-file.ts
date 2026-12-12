/**
 * Opening a shared `.json` block or panel file from the OS (RETHINK.md Part 3 item 20): macOS `open-file`,
 * first-launch `process.argv`, and `second-instance` `argv`. Main reads the file safely (size-capped, UTF-8),
 * infers its block kind or panel manifest, and delivers a typed payload to the renderer so nothing writes before Add.
 * No Electron import here, so `node:test` exercises the reader and classifier directly.
 */
import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import type { BlockRef } from '@aplos/contract';
import { PanelManifest } from '@aplos/contract/panels/manifest';

type BlockKind = BlockRef['kind'];

export const BLOCK_FILE_EVENT = 'open-block-file';
export const MAX_BLOCK_FILE_BYTES = 64 * 1024;
const MAX_PENDING_BLOCK_FILES = 8;

export type OpenBlockFilePayload =
  | {
      readonly kind: 'block';
      readonly ref: { readonly kind: BlockKind; readonly name: string };
      readonly text: string;
    }
  | {
      readonly kind: 'panel';
      readonly name: string;
      readonly manifest: PanelManifest;
    }
  | {
      readonly kind: 'invalid';
      readonly name: string;
      readonly reason: string;
    };

const VALID_BLOCK_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const URI_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

const FOLDER_KINDS: Readonly<Record<string, BlockKind>> = {
  sections: 'section',
  treatments: 'treatment',
  rules: 'rule',
  themes: 'theme',
  keys: 'keys',
};

const SCHEMA_KINDS: readonly (readonly [RegExp, BlockKind])[] = [
  [/section\.schema\.json$/i, 'section'],
  [/treatment\.schema\.json$/i, 'treatment'],
  [/rule\.schema\.json$/i, 'rule'],
  [/theme\.schema\.json$/i, 'theme'],
  [/keys\.schema\.json$/i, 'keys'],
  [/home\.schema\.json$/i, 'home'],
];

/** Extracts `.json` file paths from process / second-instance argv, resolving relative paths against `workingDirectory`. */
export function blockFileArgs(argv: readonly string[], workingDirectory?: string): string[] {
  const raw = argv
    .slice(1)
    .filter(
      arg =>
        typeof arg === 'string' &&
        arg.length > 0 &&
        !arg.includes('\0') &&
        !arg.startsWith('-') &&
        !URI_SCHEME.test(arg) &&
        /\.json$/i.test(arg),
    );
  if (!workingDirectory) return raw;
  return raw.map(arg => resolve(workingDirectory, arg));
}

function blockNameOf(filePath: string, kind: BlockKind): string {
  if (kind === 'home') return 'home';
  const stem = basename(filePath, extname(filePath)).trim();
  if (VALID_BLOCK_NAME.test(stem)) return stem;
  const cleaned = stem
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'block';
}

function displayNameOf(filePath: string): string {
  const stem = basename(filePath, extname(filePath)).trim();
  return stem.length > 0 ? stem : 'block';
}

function schemaKindOf(obj: Record<string, unknown>): BlockKind | 'panel' | undefined {
  const schema =
    Object.hasOwn(obj, '$schema') && typeof obj.$schema === 'string' ? obj.$schema : '';
  for (const [pattern, kind] of SCHEMA_KINDS) {
    if (pattern.test(schema)) return kind;
  }
  if (/panel/i.test(schema)) return 'panel';
  return undefined;
}

function shapeKindOf(obj: Record<string, unknown>): BlockKind | undefined {
  if (Object.hasOwn(obj, 'actions')) return 'rule';
  if (Object.hasOwn(obj, 'shape')) return 'treatment';
  if (Object.hasOwn(obj, 'light') || Object.hasOwn(obj, 'night')) return 'theme';
  if (Object.hasOwn(obj, 'bindings')) return 'keys';
  if (Object.hasOwn(obj, 'sections')) return 'home';
  return undefined;
}

function hasPanelFields(obj: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(obj, 'depth') ||
    Object.hasOwn(obj, 'irreversible') ||
    (Object.hasOwn(obj, 'mail') && (Object.hasOwn(obj, 'commands') || Object.hasOwn(obj, 'title')))
  );
}

function pathKindOf(filePath: string, obj: Record<string, unknown>): BlockKind | undefined {
  const parent = basename(dirname(filePath)).toLowerCase();
  if (Object.hasOwn(FOLDER_KINDS, parent)) return FOLDER_KINDS[parent];
  if (basename(filePath).toLowerCase() === 'home.json') return 'home';
  if (Object.hasOwn(obj, 'match') || Object.hasOwn(obj, 'title')) return 'section';
  return undefined;
}

function invalidPanel(
  name: string,
  detail: string | undefined,
  hasSchema: boolean,
): OpenBlockFilePayload {
  if (hasSchema) {
    return {
      kind: 'invalid',
      name,
      reason: 'Invalid panel manifest: $schema is not supported in panel manifests.',
    };
  }
  return {
    kind: 'invalid',
    name,
    reason: detail ? `Invalid panel manifest: ${detail}` : 'That panel manifest is not valid.',
  };
}

/** Classifies a `.json` file's UTF-8 text into a settings block, a panel manifest, or a plain-words refusal. */
export function classifyBlockFile(filePath: string, text: string): OpenBlockFilePayload {
  const fallbackName = displayNameOf(filePath);
  if (text.length > MAX_BLOCK_FILE_BYTES) {
    return {
      kind: 'invalid',
      name: fallbackName,
      reason: 'That file is too large to be a block.',
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: 'invalid', name: fallbackName, reason: 'That file is not valid JSON.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'invalid', name: fallbackName, reason: 'A block file must be a JSON object.' };
  }
  const obj = parsed as Record<string, unknown>;
  const hasSchema = Object.hasOwn(obj, '$schema');
  const explicit = schemaKindOf(obj);
  if (explicit === 'panel') {
    const manifest = PanelManifest.safeParse(obj);
    return manifest.success
      ? { kind: 'panel', name: manifest.data.name, manifest: manifest.data }
      : invalidPanel(fallbackName, manifest.error.issues[0]?.message, hasSchema);
  }
  if (explicit) {
    return { kind: 'block', ref: { kind: explicit, name: blockNameOf(filePath, explicit) }, text };
  }

  const manifest = PanelManifest.safeParse(obj);
  if (manifest.success) {
    return { kind: 'panel', name: manifest.data.name, manifest: manifest.data };
  }

  const byShape = shapeKindOf(obj);
  if (byShape) {
    return { kind: 'block', ref: { kind: byShape, name: blockNameOf(filePath, byShape) }, text };
  }
  if (hasPanelFields(obj)) {
    return invalidPanel(fallbackName, manifest.error.issues[0]?.message, hasSchema);
  }

  const byPath = pathKindOf(filePath, obj);
  if (byPath) {
    return { kind: 'block', ref: { kind: byPath, name: blockNameOf(filePath, byPath) }, text };
  }

  const base = basename(filePath).toLowerCase();
  const parent = basename(dirname(filePath)).toLowerCase();
  if (base === 'manifest.json' || parent === 'panels') {
    return invalidPanel(fallbackName, manifest.error.issues[0]?.message, hasSchema);
  }
  return {
    kind: 'invalid',
    name: fallbackName,
    reason: 'Aplos does not recognize this file as a block or panel.',
  };
}

/** Reads a regular `.json` block file from disk via a single non-following descriptor (size-capped) without writing anything. */
export async function readBlockFile(filePath: string): Promise<OpenBlockFilePayload> {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.includes('\0')) {
    return { kind: 'invalid', name: 'block', reason: 'Aplos could not read that file.' };
  }
  const fallbackName = displayNameOf(filePath);
  if (!/\.json$/i.test(filePath)) {
    return {
      kind: 'invalid',
      name: fallbackName,
      reason: 'Aplos only opens .json block or panel files.',
    };
  }
  const noFollow = constants.O_NOFOLLOW ?? 0;
  const nonBlock = constants.O_NONBLOCK ?? 0;
  const openFlags = constants.O_RDONLY | noFollow | nonBlock;
  let handle: FileHandle | undefined;
  try {
    if (noFollow === 0) {
      const linkInfo = await lstat(filePath);
      if (!linkInfo.isFile()) {
        return { kind: 'invalid', name: fallbackName, reason: 'Aplos could not read that file.' };
      }
    }
    handle = await open(filePath, openFlags);
    const info = await handle.stat();
    if (!info.isFile()) {
      return { kind: 'invalid', name: fallbackName, reason: 'Aplos could not read that file.' };
    }
    if (info.size > MAX_BLOCK_FILE_BYTES) {
      return {
        kind: 'invalid',
        name: fallbackName,
        reason: 'That file is too large to be a block.',
      };
    }
    const limit = MAX_BLOCK_FILE_BYTES + 1;
    const buf = Buffer.allocUnsafe(limit);
    let total = 0;
    while (total < limit) {
      const { bytesRead } = await handle.read(buf, total, limit - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > MAX_BLOCK_FILE_BYTES) {
      return {
        kind: 'invalid',
        name: fallbackName,
        reason: 'That file is too large to be a block.',
      };
    }
    const text = buf.subarray(0, total).toString('utf8');
    return classifyBlockFile(filePath, text);
  } catch {
    return { kind: 'invalid', name: fallbackName, reason: 'Aplos could not read that file.' };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** Files opened before the main window finished loading; drained in `windows.ts` on `did-finish-load`. */
export const pendingBlockFiles: OpenBlockFilePayload[] = [];

export function queueBlockFile(payload: OpenBlockFilePayload): void {
  pendingBlockFiles.push(payload);
  if (pendingBlockFiles.length > MAX_PENDING_BLOCK_FILES) pendingBlockFiles.shift();
}
