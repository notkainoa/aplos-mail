/**
 * The reader panel in the running app (RETHINK Part 3 item 30): the bundled panel at `aplos-panel://reader/` sits in
 * its sandboxed frame above the letter, which stays in the core's safe mail frame. Its Done, Later and Trash run the
 * reader's own optimistic actions (one toast, Undo, a plain refusal), so the panel only hears confirmed or refused and
 * shows Retry. The record is the engine's (`api.record`): a correction says so on the core's toast, with Undo, and
 * a `Record` change re-reads the one on show. Reply and the rest come back as keys and run through the shell's key layer.
 */
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { PanelKeys } from '@aplos/contract/panels/protocol';
import { chordId } from '../../commands/keys';
import type { Registry } from '../../commands/registry';
import { api, subscribeRecords, type ThreadAction } from '../../data';
import { dismissToast, pushToast, useShellRegistry } from '../../shell';
import {
  createApiCore,
  type ApiCore,
  type Correction,
  type Triage,
} from '../../shell/panels/api-core';
import { apiRecordPort, type Corrected } from '../../shell/panels/api-records';
import { grantFor } from '../../shell/panels/grant';
import { PanelFrame } from '../../shell/panels/PanelFrame';
import { liveTheme } from '../../shell/panels/theme';
import { failurePhrase } from '../home/homeRows';
import { READER_PANEL_MANIFEST } from './panel/manifest';
import { SECTION_NAMES } from './panel/readerPanelModel';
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

function letterOf(root: HTMLElement | null, threadId: string): HTMLElement | null {
  return (
    root?.querySelector<HTMLElement>(
      `.aplos-reader__letter[data-thread="${CSS.escape(threadId)}"]`,
    ) ?? null
  );
}

/** What the core reads at call time: J / K changes the thread under one core, so one frame serves the reading. */
interface Current extends ReaderPanelHostProps {
  readonly registry: Pick<Registry, 'bindingsFor'>;
}

function readerCore(current: { readonly current: Current }): ApiCore {
  const now = () => current.current;
  return createApiCore({
    records: apiRecordPort({ calls: api.record, corrected: toastCorrection }),
    act: action =>
      'conversationId' in action && action.conversationId === now().threadId
        ? runTriage(now().actions, now().threadId, action)
        : null,
    refusal: refusalOf,
    open: id => letterOf(now().root.current, id)?.scrollIntoView({ block: 'start' }),
    key: chord => now().root.current?.dispatchEvent(new KeyboardEvent('keydown', keyInitOf(chord))),
    keys: () => panelKeysOf(now().registry),
    theme: () => liveTheme(),
    density: () => 'comfortable',
  });
}

export function ReaderPanelHost(props: ReaderPanelHostProps) {
  const { registry } = useShellRegistry();
  const latest = useRef<Current>({ ...props, registry });
  latest.current = { ...props, registry };
  const core = useMemo(() => readerCore(latest), []);
  // A record that changed under the panel (a correction, a new decision) reaches it as a record change.
  useEffect(
    () =>
      subscribeRecords(() => {
        const id = latest.current.threadId;
        void core.record(id).then(record => {
          if (record && id === latest.current.threadId) core.emit([{ change: 'moved', record }]);
        });
      }),
    [core],
  );
  if (!READER_GRANT) return null;
  return (
    <div className="aplos-reader__panel">
      <PanelFrame
        manifest={READER_PANEL_MANIFEST}
        grant={READER_GRANT}
        core={core}
        conversationId={props.threadId}
      />
    </div>
  );
}
