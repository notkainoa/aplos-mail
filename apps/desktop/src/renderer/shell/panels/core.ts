/**
 * The core behind an installed panel's wall in the running app, over the data layer's `Record/*` reads and
 * `Thread/act`. A section reads Home's pages and keeps that section's records (there's no per-section read yet). A
 * `Record` state change carries no ids, so the core re-reads the records the panel has seen and pushes what moved or
 * went; a new record reaches the panel on its next read. Full text, sending, forwarding and deleting forever aren't
 * wired yet: the text is empty and those changes are refused with a plain reason.
 */
import { useMemo } from 'react';
import type { PanelAction, PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import { api, subscribeRecords, type DataApi, type ThreadAction } from '../../data';
import { openThread } from '../index';
import { replayCoreChord, chordOfEvent } from './keys';
import { liveTheme } from './theme';
import type { PanelAnswer, PanelCore } from './wall';

export const NOT_YET = "Panels can't send, forward or delete forever yet. Nothing changed.";
export const FAILED = "That didn't go through. Nothing changed.";

/** Home pages read for one section page before the core answers with what it found. */
const MAX_PAGES = 20;
/** The records whose changes are pushed, newest read last. */
const MAX_SEEN = 200;

const TREATMENTS = ['line', 'brief', 'full', 'hidden'] as const;
type Treatment = (typeof TREATMENTS)[number];

export interface HomePage {
  readonly records: readonly PanelRecord[];
  readonly next?: string;
}

/** What the app core needs from the data layer; tests pass fakes. */
export interface AppPanelPorts {
  home(args: { readonly after?: string; readonly limit: number }): Promise<HomePage>;
  get(conversationId: string): Promise<PanelRecord>;
  correct(args: {
    readonly opId: string;
    readonly conversationId: string;
    readonly section: string;
    readonly treatment: Treatment;
  }): Promise<unknown>;
  act(opId: string, conversationId: string, action: ThreadAction): Promise<unknown>;
  subscribe(listener: () => void): () => void;
  open(conversationId: string): void;
}

export function threadActionOf(action: PanelAction): ThreadAction | undefined {
  switch (action.op) {
    case 'done':
      return { type: 'done' };
    case 'later':
      return action.until === undefined
        ? { type: 'later' }
        : { type: 'later', until: action.until };
    case 'home':
      return { type: 'restore' };
    case 'read':
      return { type: action.read ? 'read' : 'unread' };
    case 'label':
      return { type: 'labels', add: action.add, remove: action.remove };
    case 'trash':
      return { type: 'trash' };
    default:
      return undefined;
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.slice(0, 300);
  return FAILED;
}

function treatmentOf(value: string): Treatment | undefined {
  return TREATMENTS.find(known => known === value);
}

function seenRecords() {
  const seen = new Map<string, PanelRecord>();
  function remember(records: readonly PanelRecord[]) {
    for (const record of records) {
      seen.delete(record.conversationId);
      seen.set(record.conversationId, record);
    }
    for (const id of seen.keys()) {
      if (seen.size <= MAX_SEEN) break;
      seen.delete(id);
    }
  }
  return { seen, remember };
}

async function changeOf(
  ports: AppPanelPorts,
  before: PanelRecord,
): Promise<RecordChange | undefined> {
  const after = await ports.get(before.conversationId).catch(() => undefined);
  if (!after) {
    return { change: 'removed', conversationId: before.conversationId, section: before.section };
  }
  if (JSON.stringify(after) === JSON.stringify(before)) return undefined;
  if (after.section === before.section) return { change: 'moved', record: after };
  return { change: 'moved', record: after, from: before.section };
}

export function createAppPanelCore(ports: AppPanelPorts): PanelCore {
  const { seen, remember } = seenRecords();
  let reading: Promise<unknown> = Promise.resolve();

  async function readSection(section: string, after: string | undefined, limit: number) {
    let cursor = after;
    for (let page = 0; page < MAX_PAGES; page++) {
      const home = await ports.home(cursor === undefined ? { limit } : { after: cursor, limit });
      const records = home.records.filter(record => record.section === section);
      cursor = home.next;
      if (records.length > 0 || cursor === undefined) {
        remember(records);
        return cursor === undefined ? { records } : { records, next: cursor };
      }
    }
    return cursor === undefined ? { records: [] } : { records: [], next: cursor };
  }

  async function record(conversationId: string) {
    const found = await ports.get(conversationId).catch(() => undefined);
    if (found) remember([found]);
    return found;
  }

  async function correct(id: string, action: Extract<PanelAction, { op: 'correct' }>) {
    const current = await ports.get(action.conversationId);
    const treatment = action.treatment ?? treatmentOf(current.treatment);
    if (!treatment) return { ok: false, reason: FAILED } as const;
    await ports.correct({
      opId: id,
      conversationId: action.conversationId,
      section: action.section ?? current.section,
      treatment,
    });
    return { ok: true } as const;
  }

  async function apply(id: string, action: PanelAction): Promise<PanelAnswer> {
    try {
      if (action.op === 'correct') return await correct(id, action);
      const thread = threadActionOf(action);
      if (!thread || !('conversationId' in action)) return { ok: false, reason: NOT_YET };
      await ports.act(id, action.conversationId, thread);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  }

  async function changes(): Promise<RecordChange[]> {
    const found = await Promise.all([...seen.values()].map(before => changeOf(ports, before)));
    const out = found.filter((change): change is RecordChange => change !== undefined);
    for (const change of out) {
      if (change.change === 'removed') seen.delete(change.conversationId);
      else seen.set(change.record.conversationId, change.record);
    }
    return out;
  }

  function onChange(listener: (changes: RecordChange[]) => void) {
    return ports.subscribe(() => {
      reading = reading.then(changes).then(out => {
        if (out.length > 0) listener(out);
      });
    });
  }

  return {
    readSection,
    record,
    text: async () => [],
    apply,
    open: id => ports.open(id),
    key: chord => {
      const core = chordOfEvent({ key: chord });
      if (core) replayCoreChord(core);
    },
    keys: () => ({ bindings: [] }),
    theme: () => liveTheme(),
    density: () => 'comfortable',
    onChange,
  };
}

type ActArgs = Parameters<DataApi['thread']['act']>[0];
type CorrectArgs = Parameters<DataApi['record']['correct']>[0];

export function dataPanelPorts(): AppPanelPorts {
  return {
    home: args => api.record.home(args),
    get: async conversationId => (await api.record.get({ conversationId })).record,
    correct: args => api.record.correct(args as CorrectArgs),
    act: (opId, conversationId, action) =>
      api.thread.act({ opId, ids: [conversationId], action } as ActArgs).receipt,
    subscribe: subscribeRecords,
    open: id => openThread(id),
  };
}

export function usePanelCore(): PanelCore {
  return useMemo(() => createAppPanelCore(dataPanelPorts()), []);
}
