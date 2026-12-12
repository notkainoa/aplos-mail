import type { AiToolSpec } from '../../host';
import { BLOCK_NAME } from '../../../blocks/folders';
import type { BlockFileKind } from '../../../blocks/types';
import {
  blockPath,
  checkBlock,
  HOME_NAME,
  type BlockFiles,
  type BlockLoader,
  type BlockRef,
  type ChangeLine,
} from '../../../blocks/loader';
import { historyEntry } from '../../../blocks/loader/history';

/*
 * The sidebar agent's one writing tool (RETHINK.md Part 3 items 8, 15, 20, 22, 27; Part 4 item 1): create, edit or
 * delete a settings block file. Every write is schema-checked first, so a bad one is refused with the reason and the
 * agent can fix it. The block loader then writes it, keeps the old version in `.history/` and names the change in one
 * plain line with Undo. Our defaults are read-only: editing one writes your copy, and deleting your copy brings ours
 * back (item 28). Panels are code and never written here.
 */

export type BlockToolAction = 'create' | 'edit' | 'delete';

export interface BlockToolDeps {
  loader: Pick<
    BlockLoader,
    'save' | 'remove' | 'undo' | 'original' | 'current' | 'refresh' | 'history'
  >;
  /** Your data folder, read to tell a new block from an edit and to check an Undo still fits. */
  user: Pick<BlockFiles, 'read'>;
}

/** `undo` is the history entry the loader puts back; absent when the change cannot be undone. */
export type BlockToolResult =
  { ok: true; line: string; undo?: string } | { ok: false; reason: string };

export type BlockUndoResult = { ok: true; line: string } | { ok: false; reason: string };

const KINDS: readonly BlockFileKind[] = ['section', 'treatment', 'rule', 'theme', 'keys', 'home'];
const ACTIONS: readonly BlockToolAction[] = ['create', 'edit', 'delete'];
const KIND_SET = new Set<string>(KINDS);
const ACTION_SET = new Set<string>(ACTIONS);
const CALL_KEYS = new Set<string>(['action', 'kind', 'name', 'block']);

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
        description: 'The file name without .json, such as "Soccer". Not used for home.',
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
  ref: BlockRef;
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

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function parseKind(kind: unknown): BlockFileKind | { reason: string } {
  if (kind === 'panel')
    return {
      reason: 'Panels are code, so they cannot be written here; ask your coding agent instead.',
    };
  if (typeof kind === 'string' && KIND_SET.has(kind)) return kind as BlockFileKind;
  return { reason: `kind must be one of ${KINDS.join(', ')}.` };
}

function parseName(kind: BlockFileKind, name: unknown): string | { reason: string } {
  if (kind === 'home') return HOME_NAME;
  if (typeof name === 'string' && BLOCK_NAME.test(name)) return name;
  return {
    reason: 'name must be 1 to 64 letters, digits, - or _, starting with a letter or digit.',
  };
}

/** The model's arguments as a call, or why they cannot be one. */
export function parseCall(args: string): Call | { reason: string } {
  const raw = parseJson(args);
  if (!isObject(raw)) return { reason: 'The arguments are not a JSON object.' };
  for (const key of Object.keys(raw)) {
    if (!CALL_KEYS.has(key)) return { reason: `Unknown argument: ${key.slice(0, 64)}.` };
  }
  const rawAction = own(raw, 'action');
  if (typeof rawAction !== 'string' || !ACTION_SET.has(rawAction))
    return { reason: 'action must be create, edit or delete.' };
  const kind = parseKind(own(raw, 'kind'));
  if (typeof kind !== 'string') return kind;
  const name = parseName(kind, own(raw, 'name'));
  if (typeof name !== 'string') return name;
  const action = rawAction as BlockToolAction;
  const rawBlock = own(raw, 'block');
  if (action !== 'delete' && !isObject(rawBlock))
    return { reason: `${action} needs the whole block.` };
  return {
    action,
    ref: { kind, name },
    block: action !== 'delete' && isObject(rawBlock) ? rawBlock : undefined,
  };
}

/** "section Soccer", or "the Home order" for the home file. */
function subject(ref: BlockRef): string {
  return ref.kind === 'home' ? 'the Home order' : `${ref.kind} ${ref.name}`;
}

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

function answer(change: ChangeLine | undefined, ref: BlockRef): BlockToolResult {
  if (change === undefined)
    return refuse(`The ${subject(ref)} already says that; nothing changed.`);
  if (change.undo === undefined) return { ok: true, line: change.line };
  return { ok: true, line: `${change.line} Undo`, undo: change.undo };
}

const fileText = (block: Record<string, unknown>) => `${JSON.stringify(block, null, 2)}\n`;

async function write(call: Call, deps: BlockToolDeps): Promise<BlockToolResult> {
  const text = fileText(call.block ?? {});
  const checked = checkBlock(call.ref.kind, text);
  if (!checked.ok) return refuse(`Not saved: ${checked.reason}`);
  const path = blockPath(call.ref);
  const exists =
    (await deps.user.read(path)) !== undefined ||
    (await deps.loader.original(call.ref)) !== undefined;
  const what = subject(call.ref);
  if (call.action === 'create' && exists)
    return refuse(`There is already a ${what}; edit it instead.`);
  if (call.action === 'edit' && !exists) return refuse(`There is no ${what}; create it instead.`);
  const change = await deps.loader.save(call.ref, text);
  const skipped = skippedReason(deps, path);
  if (change === undefined || skipped === undefined) return answer(change, call.ref);
  return putBack(deps, change, `${capital(what)} would be skipped: ${skipped}`);
}

/** Why the loader skips your file at `path` (a theme's contrast, a keys file's commands), if it does. */
function skippedReason(deps: BlockToolDeps, path: string): string | undefined {
  const skip = deps.loader.current().skipped.find(s => s.path === path && s.source === 'user');
  return skip?.reason;
}

/**
 * A save the loader skips is put back, so a bad block is refused like one that fails its schema. It goes through the
 * same check as Undo, so a change made meanwhile (a reset in Settings) is kept rather than undone.
 */
async function putBack(
  deps: BlockToolDeps,
  change: ChangeLine,
  reason: string,
): Promise<BlockToolResult> {
  if (change.undo === undefined) return refuse(`Saved, but ${reason}`);
  await undoBlockWrite(change.undo, deps);
  return refuse(`Not saved: ${reason}`);
}

async function remove(call: Call, deps: BlockToolDeps): Promise<BlockToolResult> {
  const mine = await deps.user.read(blockPath(call.ref));
  const ours = (await deps.loader.original(call.ref)) !== undefined;
  const what = subject(call.ref);
  if (mine === undefined && ours)
    return refuse(`The ${what} is one of Aplos's own and cannot be deleted; edit it instead.`);
  if (mine === undefined) return refuse(`There is no ${what}.`);
  return answer(await deps.loader.remove(call.ref), call.ref);
}

const ACTION_HANDLERS = new Map<
  BlockToolAction,
  (call: Call, deps: BlockToolDeps) => Promise<BlockToolResult>
>([
  ['create', write],
  ['edit', write],
  ['delete', remove],
]);

/** Runs one `write_block` call from the model's raw arguments. */
export async function runBlockTool(args: string, deps: BlockToolDeps): Promise<BlockToolResult> {
  const call = parseCall(args);
  if ('reason' in call) return refuse(call.reason);
  const handler = ACTION_HANDLERS.get(call.action);
  if (!handler) return refuse('action must be create, edit or delete.');
  return handler(call, deps);
}

/** The tool message the model reads back: the plain line, or the refusal it should fix. */
export function toolReply(result: BlockToolResult): string {
  return result.ok ? result.line.replace(/ Undo$/, '') : `Refused. ${result.reason}`;
}

/** The text the change after `undo` found, which is what that change wrote: the next kept version, or the file now. */
async function wroteBy(undo: string, deps: BlockToolDeps, ref: BlockRef) {
  const history = await deps.loader.history(ref);
  const at = history.findIndex(entry => entry.id === undo);
  if (at < 0) return { known: false as const };
  const next = history[at - 1];
  if (next === undefined)
    return { known: true as const, text: await deps.user.read(blockPath(ref)) };
  return { known: true as const, text: next.absent ? undefined : await deps.user.read(next.id) };
}

/**
 * Undo for one of the tool's lines: the loader puts the kept version back (an undo can itself be undone). It only
 * undoes that one change: once the block has changed again since, it is refused, so a newer edit is never lost. The
 * loader checks the file still reads what that change wrote in the same step as the undo, so a reset in Settings
 * between this check and the undo is kept too.
 */
export async function undoBlockWrite(undo: string, deps: BlockToolDeps): Promise<BlockUndoResult> {
  const entry = historyEntry(undo);
  if (entry === undefined) return refuse('There was nothing to undo.');
  await deps.loader.refresh();
  const wrote = await wroteBy(undo, deps, entry.ref);
  if (!wrote.known) return refuse('There was nothing to undo.');
  const change = await deps.loader.undo(undo, { expect: wrote.text }).catch(() => undefined);
  if (change !== undefined && 'changedMeanwhile' in change)
    return refuse(
      `${capital(subject(entry.ref))} changed again since, so this was not undone. Undo the newer change first.`,
    );
  if (change === undefined) return refuse('There was nothing to undo.');
  return { ok: true, line: change.line };
}
