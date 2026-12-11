/**
 * The reader panel in the running app (RETHINK Part 3 item 30): the bundled panel at `aplos-panel://reader/` sits in
 * its sandboxed frame above the letter, which stays in the core's safe mail frame. Its Done, Later and Trash run the
 * reader's own optimistic actions (one toast, Undo, a plain refusal), so the panel only hears confirmed or refused and
 * shows Retry. The record is the engine's (`api.record`): a correction says so on the core's toast, with Undo, and
 * a `Record` change re-reads the one on show. Reply and the rest come back as keys and run through the shell's key layer.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { PanelGrant, PanelKeys, PanelRecord } from '@aplos/contract/panels/protocol';
import { chordId } from '../../commands/keys';
import type { Registry } from '../../commands/registry';
import { api, learn, subscribeRecords, type LearnSignal, type ThreadAction } from '../../data';
import { dismissToast, pushToast, useShellRegistry } from '../../shell';
import {
  createApiCore,
  type ApiCore,
  type Correction,
  type RecordPort,
  type Triage,
} from '../../shell/panels/api-core';
import { apiRecordPort, type Corrected, type RecordCalls } from '../../shell/panels/api-records';
import { grantFor, sectionGranted } from '../../shell/panels/grant';
import { usePanels, type InstalledPanel } from '../../shell/panels/installs';
import { loadablePanel } from '../../shell/panels/open';
import { PanelFrame } from '../../shell/panels/PanelFrame';
import { liveTheme } from '../../shell/panels/theme';
import { failurePhrase } from '../home/homeRows';
import { READER_PANEL_MANIFEST } from './panel/manifest';
import { SECTION_NAMES, shortStands } from './panel/readerPanelModel';
import type { ReaderActions } from './readerActions';

const READER_GRANT = grantFor(READER_PANEL_MANIFEST);
/** The reader inherits the lists' keys (DESIGN §8); its own win, so they come first. */
const PANEL_CONTEXTS = ['reader', 'list'] as const;

/** The keys file as the shell resolved it, for the reader's contexts: the panel runs what it binds, the rest come back. */
export function panelKeysOf(registry: Pick<Registry, 'bindingsFor'>): PanelKeys {
  return {
    bindings: PANEL_CONTEXTS.flatMap(context =>
      registry
        .bindingsFor(context)
        .map(binding => ({ context, chord: chordId(binding.chord), command: binding.commandId })),
    ),
  };
}

export interface ReaderPanelHostProps {
  readonly threadId: string;
  readonly actions: ReaderActions;
  /** The reader's root: keys the panel hands back are replayed here, under the shell's key layer. */
  readonly root: RefObject<HTMLElement | null>;
  /** Whether the panel shows this thread (it has a record the grant covers); the letter keeps its own bar when not. */
  onUp?(up: boolean): void;
}

/**
 * The grant of the reader main serves: ours with what its manifest asks, or a copy of yours in its place with only what
 * you gave it. None while main has listed no reader that may load.
 */
export function readerGrantOf(panel: InstalledPanel | undefined): PanelGrant | null {
  if (!panel) return null;
  return (panel.source === 'default' ? READER_GRANT : panel.grant) ?? null;
}

/** The panel shows a thread only when it has a record and the grant covers its section. */
export function panelShows(record: PanelRecord | undefined, grant: PanelGrant | null): boolean {
  return !!record && !!grant && sectionGranted(grant, record.section);
}

type MakeKey = (type: 'keydown' | 'keyup', init: KeyboardEventInit) => Event;
const keyEvent: MakeKey = (type, init) => new KeyboardEvent(type, init);

/** A key the panel handed back, pressed and let go, so the shell never takes it for a held key. */
export function replayChord(
  target: EventTarget | null | undefined,
  chord: string,
  make = keyEvent,
) {
  const init = keyInitOf(chord);
  target?.dispatchEvent(make('keydown', init));
  target?.dispatchEvent(make('keyup', init));
}

/** The thread action a panel change stands for, for the core's refusal wording. */
export function threadActionOf(action: Triage): ThreadAction | null {
  switch (action.op) {
    case 'done':
      return { type: 'done' };
    case 'later':
      return { type: 'later' };
    case 'trash':
      return { type: 'trash' };
    case 'home':
      return { type: 'restore' };
    case 'read':
      return { type: action.read ? 'read' : 'unread' };
    default:
      return null;
  }
}

export function refusalOf(action: Triage): string {
  const thread = threadActionOf(action);
  return thread ? `Couldn’t ${failurePhrase(thread)}.` : 'Couldn’t do that here.';
}

/** Runs a panel change: Done, Later and Trash as the reader's own, read state quietly, anything else is refused. */
export function runTriage(actions: ReaderActions, threadId: string, action: Triage) {
  if (action.op === 'done') return actions.done() ?? null;
  if (action.op === 'later') return actions.later() ?? null;
  if (action.op === 'trash') return actions.trash() ?? null;
  const thread = threadActionOf(action);
  if (!thread) return Promise.reject(new Error('unsupported'));
  return api.thread.act({ ids: [threadId], action: thread }).receipt;
}

/** A keys-file chord ("shift+r", "alt+ArrowUp") as the keydown the shell's key layer reads. */
export function keyInitOf(chord: string): KeyboardEventInit {
  const parts = chord.split('+');
  const key = parts.pop() ?? '';
  const mods = new Set(parts.map(part => part.toLowerCase()));
  const shifted = mods.has('shift') && key.length === 1 ? key.toUpperCase() : key;
  return {
    key: key === 'Space' ? ' ' : shifted,
    shiftKey: mods.has('shift'),
    altKey: mods.has('alt'),
    metaKey: mods.has('meta'),
    ctrlKey: mods.has('ctrl'),
    bubbles: true,
    cancelable: true,
  };
}

const SHOWN_AS: Readonly<Record<string, string>> = {
  line: 'Shown as a line',
  brief: 'Shown as a brief',
  full: 'Shown in full',
  hidden: 'Hidden',
};

/** A correction's toast line: where it went, else how it's shown now. */
export function correctionLine(correction: Correction): string {
  if (correction.section)
    return `Moved to ${SECTION_NAMES[correction.section] ?? correction.section}`;
  return SHOWN_AS[correction.treatment ?? ''] ?? 'Changed';
}

/** One toast per correction, keyed by its opId; its Undo puts back the record the correction replaced. */
export function toastCorrection(correction: Correction, result: Corrected): void {
  const id = result.receipt.opId;
  const undo = result.undo;
  pushToast({
    id,
    kind: 'info',
    message: correctionLine(correction),
    undoable: undo !== null,
    actions: undo ? [{ id: 'undo', label: 'Undo' }] : [],
    onAction: actionId => {
      if (actionId !== 'undo' || !undo) return;
      dismissToast(id);
      void api.record.undo({ undo }).catch(() => undefined);
    },
  });
}

/** What telling a "See full email" press needs: the record as the engine has it, and `Record/learn`. */
export interface SeeFullCalls {
  record(conversationId: string): Promise<PanelRecord | undefined>;
  learn(conversationId: string, signal: LearnSignal): Promise<unknown>;
}

/**
 * The panel opens the email by itself only when its short version doesn't stand, so opening one whose short version
 * stands is a "See full email" press, told to the engine (RETHINK Part 1 item 8). Best effort: a failure is dropped.
 */
export async function learnSeeFull(calls: SeeFullCalls, conversationId: string): Promise<void> {
  try {
    const record = await calls.record(conversationId);
    if (record && shortStands(record)) await calls.learn(conversationId, 'seeFull');
  } catch {
    /* learning never stands in the way of reading */
  }
}

function letterOf(root: HTMLElement | null, threadId: string): HTMLElement | null {
  return (
    root?.querySelector<HTMLElement>(
      `.aplos-reader__letter[data-thread="${CSS.escape(threadId)}"]`,
    ) ?? null
  );
}

/** Only our bundled reader opening the conversation currently on screen counts as an owner "See full email" press. */
export function mayLearnOpen(
  source: InstalledPanel['source'] | null | undefined,
  shownId: string,
  conversationId: string,
): boolean {
  return source === 'default' && conversationId === shownId;
}

/** What the core reads at call time: J / K changes the thread under one core, so one frame serves the reading. */
export interface ReaderCoreCurrent extends ReaderPanelHostProps {
  readonly registry: Pick<Registry, 'bindingsFor'>;
  readonly source: InstalledPanel['source'] | null;
}

export interface ReaderCoreDeps {
  readonly grant?: PanelGrant;
  readonly calls?: RecordCalls;
  readonly records?: RecordPort;
  readonly learn?: SeeFullCalls['learn'];
}

export function createReaderCore(
  current: { readonly current: ReaderCoreCurrent },
  deps: ReaderCoreDeps = {},
): ApiCore {
  const now = () => current.current;
  const records =
    deps.records ??
    apiRecordPort({
      calls: deps.calls ?? api.record,
      grant: deps.grant,
      corrected: toastCorrection,
    });
  const tell = deps.learn ?? learn;
  const open = (id: string) => {
    if (id !== now().threadId) return;
    letterOf(now().root.current, id)?.scrollIntoView({ block: 'start' });
    if (mayLearnOpen(now().source, now().threadId, id))
      void learnSeeFull({ record: records.record, learn: tell }, id);
  };
  return createApiCore({
    grant: deps.grant,
    records,
    act: action =>
      'conversationId' in action && action.conversationId === now().threadId
        ? runTriage(now().actions, now().threadId, action)
        : null,
    refusal: refusalOf,
    open,
    key: chord => replayChord(now().root.current, chord),
    keys: () => panelKeysOf(now().registry),
    theme: () => liveTheme(),
    density: () => 'comfortable',
  });
}

export function ReaderPanelHost(props: ReaderPanelHostProps) {
  const { registry } = useShellRegistry();
  const listed = loadablePanel(usePanels(), READER_PANEL_MANIFEST.name);
  const key = listed ? JSON.stringify([listed.source, listed.manifest, listed.grant]) : '';
  // Same source, manifest and grant, same frame: a fresh list from main must not reconnect the panel.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const panel = useMemo(() => listed, [key]);
  const grant = useMemo(() => readerGrantOf(panel), [panel]);
  const latest = useRef<ReaderCoreCurrent>({ ...props, registry, source: panel?.source ?? null });
  latest.current = { ...props, registry, source: panel?.source ?? null };
  const core = useMemo(() => (grant ? createReaderCore(latest, { grant }) : null), [grant]);
  const [up, setUp] = useState(false);
  const { threadId } = props;
  // A record that changed under the panel (a correction, a new decision) reaches it as a record change.
  useEffect(() => {
    if (!core || !grant) {
      setUp(false);
      return;
    }
    let live = true;
    let previousSection: string | undefined;
    const check = (changed: boolean) =>
      void core.record(threadId).then(record => {
        if (!live) return;
        setUp(panelShows(record, grant));
        if (changed) {
          if (record) {
            core.emit([
              previousSection && previousSection !== record.section
                ? { change: 'moved', record, from: previousSection }
                : { change: 'moved', record },
            ]);
          } else if (previousSection) {
            core.emit([{ change: 'removed', conversationId: threadId, section: previousSection }]);
          }
        }
        previousSection = record?.section;
      });
    check(false);
    const unsubscribe = subscribeRecords(() => check(true));
    return () => {
      live = false;
      unsubscribe();
    };
  }, [core, threadId, grant]);
  const shows = up && grant !== null;
  useEffect(() => latest.current.onUp?.(shows), [shows]);
  if (!panel || !grant || !core) return null;
  return (
    <div className="aplos-reader__panel" hidden={!shows}>
      <PanelFrame
        key={key}
        manifest={panel.manifest}
        grant={grant}
        core={core}
        conversationId={threadId}
      />
    </div>
  );
}
