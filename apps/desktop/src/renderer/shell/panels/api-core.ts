/**
 * The core behind a panel in the running app (RETHINK Part 3 item 30). Records come through a `RecordPort` (the
 * engine's `api.record` calls, `api-records.ts`), and
 * every other change goes through the screen's own optimistic action, so its toast, Undo and refusal are the core's.
 * The panel hears back only "confirmed" or a plain reason, and shows Retry.
 */
import type {
  PanelAction,
  PanelGrant,
  PanelKeys,
  PanelMessageText,
  PanelRecord,
  PanelTheme,
  RecordChange,
} from '@aplos/contract/panels/protocol';
import type { z } from 'zod/mini';
import { hasPendingAsk } from './confirm';
import { sectionGranted } from './grant';
import {
  panelActionPolicy,
  REFUSALS,
  visibleChanges,
  type PanelAnswer,
  type PanelCore,
} from './wall';

type MessageText = z.infer<typeof PanelMessageText>;
type Density = ReturnType<PanelCore['density']>;
export type Correction = Extract<PanelAction, { op: 'correct' }>;

/** The engine's record calls, behind one port so the stand-in and the real calls swap without the panel noticing. */
export interface RecordPort {
  record(conversationId: string): Promise<PanelRecord | undefined>;
  readSection(
    section: string,
    after: string | undefined,
    limit: number,
  ): Promise<{ records: PanelRecord[]; next?: string }>;
  text(conversationId: string): Promise<MessageText[]>;
  correct(correction: Correction): Promise<PanelAnswer>;
}

/** A triage change the screen runs as its own optimistic action: the receipt settles, or rejects when refused. */
export type Triage = Exclude<PanelAction, Correction>;

export interface ApiCoreDeps {
  readonly records: RecordPort;
  /** Optional grant enforced directly inside ApiCore as defense in depth. */
  readonly grant?: PanelGrant;
  /** Runs the change, or returns null when the screen has nothing to run it on (the reader already moved on). */
  act(action: Triage): Promise<unknown> | null;
  /** Why a refused change failed, in the core's words ("Couldn’t mark it done."). */
  refusal(action: Triage): string;
  open(conversationId: string): void;
  key(chord: string): void;
  keys(): PanelKeys;
  theme(): PanelTheme;
  density(): Density;
}

export interface ApiCore extends PanelCore {
  /** Pushes record changes to the panel (a row moved, a correction landed). */
  emit(changes: RecordChange[]): void;
}

const GONE = 'That conversation isn’t here anymore.';

/** Explicit allowlist of reversible triage ops ApiCore may dispatch (Map/Set avoids prototype lookups). */
const ALLOWED_TRIAGE_OPS = new Set<string>(['done', 'later', 'home', 'read', 'label', 'trash']);

async function settle(running: Promise<unknown> | null, reason: string): Promise<PanelAnswer> {
  if (!running) return { ok: false, reason: GONE };
  try {
    await running;
    return { ok: true };
  } catch {
    return { ok: false, reason };
  }
}

export function createApiCore(deps: ApiCoreDeps): ApiCore {
  const { grant } = deps;
  const listeners = new Set<(changes: RecordChange[]) => void>();
  const seenSections = new Map<string, string>();

  async function readVisibleRecord(id: string): Promise<PanelRecord | undefined> {
    const found = await deps.records.record(id);
    if (!found) return undefined;
    if (grant && !sectionGranted(grant, found.section)) return undefined;
    seenSections.set(found.conversationId, found.section);
    return found;
  }

  async function apply(_id: string, action: PanelAction): Promise<PanelAnswer> {
    const policy = panelActionPolicy(action.op);
    if (!policy) return { ok: false, reason: REFUSALS.unsupported };
    // ApiCore only dispatches reversible triage & corrections; irreversible actions are always refused here.
    if (policy.kind !== 'reversible') return { ok: false, reason: REFUSALS.irreversible };
    if (grant) {
      if (!('conversationId' in action) || !(await readVisibleRecord(action.conversationId))) {
        return { ok: false, reason: REFUSALS.outside };
      }
    }
    if (action.op === 'correct') return deps.records.correct(action);
    if (!ALLOWED_TRIAGE_OPS.has(action.op)) return { ok: false, reason: REFUSALS.unsupported };
    return settle(deps.act(action), deps.refusal(action));
  }

  return {
    readSection: async (section, after, limit) => {
      if (grant && !sectionGranted(grant, section)) return { records: [] };
      const page = await deps.records.readSection(section, after, limit);
      const records = grant
        ? page.records.filter(r => r.section === section && sectionGranted(grant, r.section))
        : page.records;
      for (const record of records) seenSections.set(record.conversationId, record.section);
      return page.next === undefined ? { records } : { records, next: page.next };
    },
    record: readVisibleRecord,
    text: async id => {
      if (grant) {
        if (grant.depth !== 'fullText') throw new Error(REFUSALS.depth);
        if (!(await readVisibleRecord(id))) throw new Error(REFUSALS.outside);
      }
      const messages = await deps.records.text(id);
      if (grant && !(await readVisibleRecord(id))) throw new Error(REFUSALS.outside);
      return messages;
    },
    draftScope: async () => undefined,
    apply,
    open: id => {
      if (!grant) {
        deps.open(id);
        return;
      }
      void readVisibleRecord(id).then(found => {
        if (found) deps.open(id);
      });
    },
    key: chord => {
      if (hasPendingAsk()) return;
      deps.key(chord);
    },
    keys: () => deps.keys(),
    theme: () => deps.theme(),
    density: () => deps.density(),
    onChange: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: changes => {
      const out = grant ? visibleChanges(grant, changes, seenSections) : changes;
      if (out.length === 0) return;
      for (const listener of listeners) listener(out);
    },
  };
}
