/**
 * The reader panel's own copy of one conversation (RETHINK.md Part 1 items 5-7, Part 3 items 13, 14 and 32; DESIGN.md
 * §7.5 and §8). A key changes this copy at once and returns the messages to send over the wall; the core's `confirmed`
 * settles a change and `refused` puts the copy back with the plain reason and Retry (DESIGN.md §5 rules 1 and 11).
 * Pure: no DOM, no port.
 */
import type {
  CoreToPanel,
  PanelAction,
  PanelRecord,
  PanelToCore,
} from '@aplos/contract/panels/protocol';
import { PANEL_PROTOCOL_VERSION } from '@aplos/contract/panels/protocol';

export type Treatment = 'line' | 'brief' | 'full' | 'hidden';

/** Home's sections, then the sidebar's, top to bottom (RETHINK.md Part 2). ⌥↑ moves one step up this ladder. */
export const SECTION_LADDER = [
  'needsYou',
  'updates',
  'newPeople',
  'newsletters',
  'records',
  'everythingElse',
] as const;

export const SECTION_NAMES: Readonly<Record<string, string>> = {
  needsYou: 'Needs you',
  updates: 'Updates',
  newPeople: 'New people',
  newsletters: 'Newsletters',
  records: 'Receipts and records',
  everythingElse: 'Everything else',
};

export const TREATMENT_NAMES: Readonly<Record<Treatment, string>> = {
  line: 'A line',
  brief: 'A brief',
  full: 'In full',
  hidden: 'Not shown',
};

/** A change the core has not answered yet, with the copy to put back if it refuses. */
interface Pending {
  readonly id: string;
  readonly action: PanelAction;
  readonly before: ReaderState;
}

export interface Refusal {
  readonly id: string;
  readonly action: PanelAction;
  readonly reason: string;
}

export interface ReaderState {
  readonly record: PanelRecord | null;
  /** The core has been asked to show the email in its safe frame. */
  readonly mailOpen: boolean;
  readonly whyOpen: boolean;
  /** Done, Later or Trash left the conversation; the reader shows where it went. */
  readonly left: 'done' | 'later' | 'trash' | null;
  readonly refusal: Refusal | null;
  /** The core would not hand over the record, in its plain words. */
  readonly unreadable: string | null;
}

export interface ReaderModel {
  readonly state: ReaderState;
  readonly pending: readonly Pending[];
}

export interface Step {
  readonly model: ReaderModel;
  readonly send: readonly PanelToCore[];
}

export const EMPTY_READER: ReaderModel = {
  state: {
    record: null,
    mailOpen: false,
    whyOpen: false,
    left: null,
    refusal: null,
    unreadable: null,
  },
  pending: [],
};

/**
 * Whether the short version may stand in for the email (items 6 and 7). A line needs its sentence and a brief its facts;
 * anything else, or a record that says full, shows the email itself.
 */
export function shortStands(record: PanelRecord): boolean {
  if (!record.short) return false;
  if (record.treatment === 'line') return true;
  if (record.treatment === 'brief') return (record.facts?.length ?? 0) > 0;
  return false;
}

const v = PANEL_PROTOCOL_VERSION;
const openMail = (conversationId: string): PanelToCore => ({ v, type: 'open', conversationId });

/** A record arrived (or came back): the email opens at once unless its short version stands. */
export function load(model: ReaderModel, record: PanelRecord): Step {
  const keepOpen =
    model.state.record?.conversationId === record.conversationId && model.state.mailOpen;
  const mailOpen = keepOpen || !shortStands(record);
  const state: ReaderState = { ...EMPTY_READER.state, record, mailOpen };
  const send = mailOpen && !keepOpen ? [openMail(record.conversationId)] : [];
  return { model: { state, pending: [] }, send };
}

/** "See full email": the core shows it in its frame, and the press is the signal it learns from (item 8). */
export function seeFull(model: ReaderModel): Step {
  const record = model.state.record;
  if (!record || model.state.mailOpen) return { model, send: [] };
  return {
    model: { ...model, state: { ...model.state, mailOpen: true } },
    send: [openMail(record.conversationId)],
  };
}

export function toggleWhy(model: ReaderModel): Step {
  if (!model.state.record) return { model, send: [] };
  return {
    model: { ...model, state: { ...model.state, whyOpen: !model.state.whyOpen } },
    send: [],
  };
}

/** The section one step up or down the ladder, or null at the end (or for a section the ladder doesn't know). */
export function sectionStep(section: string, direction: 'up' | 'down'): string | null {
  const at = (SECTION_LADDER as readonly string[]).indexOf(section);
  if (at < 0) return null;
  const next = direction === 'up' ? at - 1 : at + 1;
  return SECTION_LADDER[next] ?? null;
}

/** The copy after the change, as the panel shows it before the core answers. */
function applied(state: ReaderState, action: PanelAction): ReaderState {
  const record = state.record;
  if (!record) return state;
  switch (action.op) {
    case 'done':
    case 'trash':
      return { ...state, left: action.op, refusal: null };
    case 'later':
      return { ...state, left: 'later', refusal: null };
    case 'read':
      return {
        ...state,
        record: { ...record, headers: { ...record.headers, unread: !action.read } },
        refusal: null,
      };
    case 'correct':
      return { ...state, record: corrected(record, action), refusal: null };
    default:
      return { ...state, refusal: null };
  }
}

function corrected(
  record: PanelRecord,
  action: Extract<PanelAction, { op: 'correct' }>,
): PanelRecord {
  return {
    ...record,
    section: action.section ?? record.section,
    treatment: action.treatment ?? record.treatment,
    decidedBy: 'you',
    sure: true,
  };
}

/** Apply a change to the copy now and propose it. `id` is the change's own id; Retry sends the same one. */
export function propose(model: ReaderModel, id: string, action: PanelAction): Step {
  if (!model.state.record) return { model, send: [] };
  const pending = [...model.pending, { id, action, before: model.state }];
  const state = applied(model.state, action);
  const opened = shownInFull(model.state, state);
  const send: PanelToCore[] = [{ v, type: 'propose', id, action }];
  if (opened) send.push(openMail(model.state.record.conversationId));
  return {
    model: { state: opened ? { ...state, mailOpen: true } : state, pending },
    send,
  };
}

/** Correcting a conversation to "in full" shows it in full straight away. */
function shownInFull(before: ReaderState, after: ReaderState): boolean {
  if (before.mailOpen || !after.record) return false;
  return !shortStands(after.record);
}

export function correction(
  model: ReaderModel,
  change: { section?: string; treatment?: Treatment },
): PanelAction | null {
  const record = model.state.record;
  if (!record) return null;
  const section = change.section && change.section !== record.section ? change.section : undefined;
  const treatment =
    change.treatment && change.treatment !== record.treatment ? change.treatment : undefined;
  if (!section && !treatment) return null;
  return { op: 'correct', conversationId: record.conversationId, section, treatment };
}

/** Retry sends the refused change again under its own id, so it never applies twice. */
export function retry(model: ReaderModel): Step {
  const refusal = model.state.refusal;
  if (!refusal) return { model, send: [] };
  return propose(model, refusal.id, refusal.action);
}

/** One message from the core. */
export function receive(model: ReaderModel, message: CoreToPanel): Step {
  switch (message.type) {
    case 'conversation':
      return load(model, message.record);
    case 'confirmed':
      return {
        model: { ...model, pending: model.pending.filter(p => p.id !== message.id) },
        send: [],
      };
    case 'refused':
      return { model: refused(model, message.id, message.reason), send: [] };
    case 'changed':
      return changed(model, message);
    case 'readRefused':
      return {
        model: { ...model, state: { ...model.state, unreadable: message.reason } },
        send: [],
      };
    default:
      return { model, send: [] };
  }
}

/** Put the copy back as it was before the refused change, keeping later confirmed changes' order, and show Retry. */
function refused(model: ReaderModel, id: string, reason: string): ReaderModel {
  const at = model.pending.findIndex(p => p.id === id);
  if (at < 0) return model;
  const { before, action } = model.pending[at];
  const pending = model.pending.slice(0, at);
  return {
    state: {
      ...before,
      mailOpen: before.mailOpen || model.state.mailOpen,
      refusal: { id, action, reason },
    },
    pending,
  };
}

/** Sync, a rule or the decider changed this conversation's record; a change of ours still in flight wins. */
function changed(model: ReaderModel, message: Extract<CoreToPanel, { type: 'changed' }>): Step {
  const record = model.state.record;
  if (!record || model.pending.length > 0) return { model, send: [] };
  for (const change of message.changes) {
    if (change.change === 'removed' || change.record.conversationId !== record.conversationId)
      continue;
    return load(model, change.record);
  }
  return { model, send: [] };
}

/** The suggested action (Space): Reply when the conversation asks you for something, else Done. */
export function suggestion(record: PanelRecord): 'reply' | 'done' {
  return record.job === 'ask' || record.job === 'newPerson' ? 'reply' : 'done';
}
