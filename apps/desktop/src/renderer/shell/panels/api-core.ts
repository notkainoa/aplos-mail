/**
 * The core behind a panel in the running app (RETHINK Part 3 item 30). Records come through a `RecordPort` (the
 * engine's `api.record` calls, `api-records.ts`), and
 * every other change goes through the screen's own optimistic action, so its toast, Undo and refusal are the core's.
 * The panel hears back only "confirmed" or a plain reason, and shows Retry.
 */
import type {
  PanelAction,
  PanelKeys,
  PanelMessageText,
  PanelRecord,
  PanelTheme,
  RecordChange,
} from '@aplos/contract/panels/protocol';
import type { z } from 'zod/mini';
import type { PanelAnswer, PanelCore, PanelKeyContext } from './wall';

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
  /** Runs the change, or returns null when the screen has nothing to run it on (the reader already moved on). */
  act(action: Triage): Promise<unknown> | null;
  /** Why a refused change failed, in the core's words ("Couldn’t mark it done."). */
  refusal(action: Triage): string;
  open(conversationId: string): void;
  key(chord: string, context?: PanelKeyContext): void;
  keys(): PanelKeys;
  theme(): PanelTheme;
  density(): Density;
}

export interface ApiCore extends PanelCore {
  /** Pushes record changes to the panel (a row moved, a correction landed). */
  emit(changes: RecordChange[]): void;
}

const GONE = 'That conversation isn’t here anymore.';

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
  const listeners = new Set<(changes: RecordChange[]) => void>();
  return {
    readSection: (section, after, limit) => deps.records.readSection(section, after, limit),
    record: id => deps.records.record(id),
    text: id => deps.records.text(id),
    apply: (_id, action) => {
      if (action.op === 'correct') return deps.records.correct(action);
      return settle(deps.act(action), deps.refusal(action));
    },
    open: id => deps.open(id),
    key: (chord, context) => deps.key(chord, context),
    keys: () => deps.keys(),
    theme: () => deps.theme(),
    density: () => deps.density(),
    onChange: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: changes => {
      for (const listener of listeners) listener(changes);
    },
  };
}
