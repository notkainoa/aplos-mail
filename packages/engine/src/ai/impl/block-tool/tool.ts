import type { AiToolSpec } from '../../host';
import {
  BLOCK_EXTENSION,
  BLOCK_FOLDERS,
  BLOCK_NAME,
  HISTORY_FOLDER,
  HOME_FILE,
} from '../../../blocks/folders';
import type { BlockFileKind } from '../../../blocks/types';
import type { BlockFiles, CheckBlock } from './ports';

/*
 * The sidebar agent's one writing tool (RETHINK.md Part 3 items 8, 15, 20, 22, 27; Part 4 item 1): create, edit or
 * delete a settings block file. Every write is schema-checked first, keeps the old file in `.history/`, and answers
 * with one plain line and Undo. Our defaults are read-only: editing one writes your copy beside it, and deleting your
 * copy brings ours back (item 28). Panels are code and never written here.
 */

export type BlockToolAction = 'create' | 'edit' | 'delete';

export interface BlockToolDeps {
  /** Your data folder. */
  files: BlockFiles;
  /** Our default blocks, shipped read-only inside the app, by the same paths. */
  defaults: Pick<BlockFiles, 'read'>;
  check: CheckBlock;
  now: () => number;
}

/**
 * What Undo needs: the file, what this write left there (`null`: removed), the copy to put back (`null`: none) and
 * the newest `.history/` copy of the file right after the write. Every later change through this tool to your file
 * adds a newer copy, so a stale Undo is refused even when the file looks the same again.
 */
export interface BlockUndo {
  path: string;
  wrote: string | null;
  restore: string | null;
  last: string | null;
}

export type BlockToolResult =
  { ok: true; line: string; undo: BlockUndo } | { ok: false; reason: string };

export type BlockUndoResult = { ok: true; line: string } | { ok: false; reason: string };

const KINDS: readonly BlockFileKind[] = ['section', 'treatment', 'rule', 'theme', 'keys', 'home'];
const ACTIONS: readonly BlockToolAction[] = ['create', 'edit', 'delete'];

const KIND_WORD: Record<BlockFileKind, string> = {
  section: 'section',
  treatment: 'treatment',
  rule: 'rule',
  theme: 'theme',
  keys: 'keys file',
  home: 'Home order',
};

export const BLOCK_TOOL: AiToolSpec = {
  name: 'write_block',
  description:
    'Create, edit or delete one settings block file: a section (which mail appears where), a treatment (how much ' +
    'of the mail is shown), a rule (undoable actions on arriving mail), a theme (colour tokens), a keys file (key ' +
    'bindings) or the home file (the order of sections on Home). Panels are code and cannot be written here. ' +
    "Editing one of Aplos's own blocks saves your copy; deleting your copy brings Aplos's back. A block that does " +
    'not fit its schema is refused with the reason: fix it and call again.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'kind'],
    properties: {
      action: { enum: ACTIONS },
      kind: { enum: KINDS },
      name: {
        type: 'string',
        pattern: BLOCK_NAME.source,
        description: 'The file name without .json, such as "soccer". Not used for home.',
      },
      block: {
        type: 'object',
        description: 'The whole file for create and edit, without its name. Not used for delete.',
      },
    },
  },
};

interface Call {
  action: BlockToolAction;
  kind: BlockFileKind;
  name: string;
  block?: Record<string, unknown>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function refuse(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

function parseKind(kind: unknown): BlockFileKind | string {
  if (kind === 'panel')
    return 'Panels are code, so they cannot be written here; ask your coding agent instead.';
  if (KINDS.includes(kind as BlockFileKind)) return kind as BlockFileKind;
  return `kind must be one of ${KINDS.join(', ')}.`;
}

function parseName(kind: BlockFileKind, name: unknown): string | { reason: string } {
  if (kind === 'home') return 'home';
  if (typeof name === 'string' && BLOCK_NAME.test(name)) return name;
  return {
    reason: 'name must be 1 to 64 letters, digits, - or _, starting with a letter or digit.',
  };
}

/** The model's arguments as a call, or why they cannot be one. */
export function parseCall(args: string): Call | { reason: string } {
  const raw = parseJson(args);
  if (!isObject(raw)) return { reason: 'The arguments are not a JSON object.' };
  if (!ACTIONS.includes(raw.action as BlockToolAction))
    return { reason: 'action must be create, edit or delete.' };
  const kind = parseKind(raw.kind);
  if (!KINDS.includes(kind as BlockFileKind)) return { reason: kind };
  const name = parseName(kind as BlockFileKind, raw.name);
  if (typeof name !== 'string') return name;
  const action = raw.action as BlockToolAction;
  if (action !== 'delete' && !isObject(raw.block))
    return { reason: `${action} needs the whole block.` };
  return {
    action,
    kind: kind as BlockFileKind,
    name,
    block: isObject(raw.block) ? raw.block : undefined,
  };
}

export function blockPath(kind: BlockFileKind, name: string): string {
  if (kind === 'home') return HOME_FILE;
  return `${BLOCK_FOLDERS[kind]}${name}${BLOCK_EXTENSION}`;
}

/** A section's title when it has one, else its file name. */
function labelOf(kind: BlockFileKind, name: string, block: unknown): string {
  const title = kind === 'section' && isObject(block) ? block.title : undefined;
  return typeof title === 'string' ? title : name;
}

/** The two words a line opens with: "section Soccer", or "the Home order" for the home file. */
function subject(kind: BlockFileKind, label: string): string {
  return kind === 'home' ? 'the Home order' : `${KIND_WORD[kind]} ${label}`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A free `.history/` path for the current copy of `path`, stamped with the time it was replaced. */
async function historyPath(deps: BlockToolDeps, path: string): Promise<string> {
  const stamp = new Date(deps.now()).toISOString().replace(/[:.]/g, '-');
  const base = `${HISTORY_FOLDER}${path.slice(0, -BLOCK_EXTENSION.length)}.${stamp}`;
  let candidate = `${base}${BLOCK_EXTENSION}`;
  for (let n = 1; (await deps.files.read(candidate)) !== null; n++) {
    candidate = `${base}-${String(n).padStart(4, '0')}${BLOCK_EXTENSION}`;
  }
  return candidate;
}

/** The newest `.history/` copy of `path`; names sort by stamp, and a same-moment copy's `-n` sorts after it. */
async function newestHistory(deps: BlockToolDeps, path: string): Promise<string | null> {
  const slash = path.lastIndexOf('/') + 1;
  const folder = `${HISTORY_FOLDER}${path.slice(0, slash)}`;
  const prefix = `${path.slice(slash, -BLOCK_EXTENSION.length)}.`;
  const stems = (await deps.files.list(folder))
    .filter(file => file.startsWith(prefix) && file.endsWith(BLOCK_EXTENSION))
    .map(file => file.slice(0, -BLOCK_EXTENSION.length))
    .sort();
  const newest = stems.at(-1);
  return newest === undefined ? null : `${folder}${newest}${BLOCK_EXTENSION}`;
}

/** Keeps the current text of `path` in `.history/` and returns where. */
async function keep(deps: BlockToolDeps, path: string, text: string): Promise<string> {
  const copy = await historyPath(deps, path);
  await deps.files.write(copy, text);
  return copy;
}

const fileText = (block: Record<string, unknown>) => `${JSON.stringify(block, null, 2)}\n`;

function writeLine(call: Call, label: string): string {
  if (call.kind === 'home') return 'Changed the Home order. Undo';
  const verb = call.action === 'create' ? 'New' : 'Changed';
  return `${verb} ${subject(call.kind, label)}. Undo`;
}

async function write(call: Call, deps: BlockToolDeps): Promise<BlockToolResult> {
  const path = blockPath(call.kind, call.name);
  const text = fileText(call.block ?? {});
  const checked = deps.check(call.kind, text);
  if (!checked.ok) return refuse(`Not saved: ${checked.reason}`);
  const mine = await deps.files.read(path);
  const exists = mine !== null || (await deps.defaults.read(path)) !== null;
  const what = subject(call.kind, call.name);
  if (call.action === 'create' && exists)
    return refuse(`There is already a ${what}; edit it instead.`);
  if (call.action === 'edit' && !exists) return refuse(`There is no ${what}; create it instead.`);
  if (mine === text) return refuse(`The ${what} already says that; nothing changed.`);
  const restore = mine === null ? null : await keep(deps, path, mine);
  await deps.files.write(path, text);
  return {
    ok: true,
    line: writeLine(call, labelOf(call.kind, call.name, call.block)),
    undo: { path, wrote: text, restore, last: await newestHistory(deps, path) },
  };
}

function deleteLine(kind: BlockFileKind, label: string, ours: boolean): string {
  if (ours) return `${capital(subject(kind, label))} is back to Aplos's default. Undo`;
  return `Deleted ${subject(kind, label)}. Undo`;
}

async function remove(call: Call, deps: BlockToolDeps): Promise<BlockToolResult> {
  const path = blockPath(call.kind, call.name);
  const mine = await deps.files.read(path);
  const ours = (await deps.defaults.read(path)) !== null;
  const what = subject(call.kind, call.name);
  if (mine === null && ours)
    return refuse(`The ${what} is one of Aplos's own and cannot be deleted; edit it instead.`);
  if (mine === null) return refuse(`There is no ${what}.`);
  const restore = await keep(deps, path, mine);
  await deps.files.remove(path);
  const line = deleteLine(call.kind, labelOf(call.kind, call.name, parseJson(mine)), ours);
  return { ok: true, line, undo: { path, wrote: null, restore, last: restore } };
}

/** Runs one `write_block` call from the model's raw arguments. */
export async function runBlockTool(args: string, deps: BlockToolDeps): Promise<BlockToolResult> {
  const call = parseCall(args);
  if ('reason' in call) return refuse(call.reason);
  return call.action === 'delete' ? remove(call, deps) : write(call, deps);
}

/** The tool message the model reads back: the plain line, or the refusal it should fix. */
export function toolReply(result: BlockToolResult): string {
  return result.ok ? result.line.replace(/ Undo$/, '') : `Refused. ${result.reason}`;
}

/** Puts back what one write replaced; the undone version is kept in `.history/` too, so nothing is lost. */
export async function undoBlockWrite(
  undo: BlockUndo,
  deps: BlockToolDeps,
): Promise<BlockUndoResult> {
  const current = await deps.files.read(undo.path);
  const stale = current !== undo.wrote || (await newestHistory(deps, undo.path)) !== undo.last;
  if (stale) return refuse('The file changed since, so it was not undone.');
  const earlier = undo.restore === null ? null : await deps.files.read(undo.restore);
  if (undo.restore !== null && earlier === null)
    return refuse('The earlier version is gone from .history/.');
  if (current !== null) await keep(deps, undo.path, current);
  if (earlier === null) await deps.files.remove(undo.path);
  else await deps.files.write(undo.path, earlier);
  return { ok: true, line: 'Undone.' };
}
