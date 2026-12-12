/**
 * Shell command handlers for the mounted Home panel: wires forwarded shortcuts (`R`, `⇧R`, `Space`, `F`,
 * `S`, and bulk `#`) to real shell actions using the focused conversation and selection carried from the panel, and
 * gates bulk Trash behind one selection-aware confirmation with fixed target IDs.
 */
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import type { ThreadAction, ThreadId } from '../../../data';
import type { CommandHandlerTable, PushedToast } from '../../../shell';
import type { PanelKeyContext } from '../../../shell/panels/wall';
import { bulkMessage } from '../../lists/bulkTarget';
import type { Confirmation } from '../../lists/listActions';
import { UNDO_ACTION } from '../../undoOperation';
import { DICTATE, NUDGE, REPLY, REPLY_ALL, type OpenHow } from '../homeActions';
import { namedToast, senderOf } from '../homeRows';
import { suggestedActionFor, type HomeSuggestionKind } from '../panel/homeSections';
import { senderFields, type HomeActResult } from './homeCore';

export type PanelSuggestedKind = HomeSuggestionKind;

/** What Space does on a Home panel row (DESIGN §7.2): per-email action when present, else section default. */
export function panelSuggestedAction(record: PanelRecord): PanelSuggestedKind {
  return suggestedActionFor(record).kind;
}

/** Palette label for `mail.suggested` on a panel record. */
export function panelSuggestedLabel(record: PanelRecord): string {
  const suggestion = suggestedActionFor(record);
  if (suggestion.fromRecord) return suggestion.label;
  if (suggestion.kind === 'done') return 'Mark done';
  const sender = senderOf(senderFields(record));
  return suggestion.kind === 'nudge' ? `Nudge ${sender}` : `Reply to ${sender}`;
}

export interface HomePanelCommandDeps {
  /** Focus and selection context from the currently replaying forwarded key, or null. */
  context(): PanelKeyContext | null;
  /** Latest known Home record for a conversation, or undefined once it has left Home. */
  known(conversationId: string): PanelRecord | undefined;
  /** Issues one `Thread/act` operation over one or more conversations. */
  act(ids: readonly string[], action: ThreadAction): HomeActResult;
  push(toast: PushedToast): void;
  dismiss(id: string): void;
  undo(opId: string): void;
  open(id: ThreadId, how: OpenHow): void;
  /** Opens a verified `https://` URL for a per-email link action. */
  openLink?(url: string): void;
  forward(id: ThreadId): void;
  oneByOne(): void;
  confirmation(): Confirmation | null;
  setConfirmation(next: Confirmation | null): void;
  /** Clears the panel's selection after bulk Trash is confirmed. */
  clearSelection(): void;
  /** Sends a command into the mounted Home panel when a shortcut lands in the shell outside the frame. */
  panelCommand?(command: string): void;
  /** True while the mounted Home panel is ready to accept commands. */
  panelReady?(): boolean;
}

export interface HomePanelCommands {
  readonly handlers: CommandHandlerTable;
  /** Commits the fixed target IDs captured when bulk Trash confirmation opened. */
  confirmTrash(): void;
  /** Dismisses bulk Trash confirmation without sending any writes. */
  cancelTrash(): void;
}

function pushUndoToast(
  deps: HomePanelCommandDeps,
  opId: string,
  receipt: Promise<unknown>,
  kind: PushedToast['kind'],
  message: string,
  errorMessage: string,
): void {
  deps.push({
    id: opId,
    kind,
    message,
    undoable: true,
    actions: [UNDO_ACTION],
    onAction: actionId => {
      if (actionId !== UNDO_ACTION.id) return;
      deps.dismiss(opId);
      deps.undo(opId);
    },
  });
  receipt.catch(() => {
    deps.dismiss(opId);
    deps.push({ id: `${opId}:error`, kind: 'error', message: errorMessage, undoable: false });
  });
}

function runDone(deps: HomePanelCommandDeps, id: string, record: PanelRecord | undefined): void {
  const { opId, receipt } = deps.act([id], { type: 'done' });
  pushUndoToast(
    deps,
    opId,
    receipt,
    'done',
    namedToast('Done', senderFields(record)),
    'Couldn’t mark it done.',
  );
}

function runSuggested(deps: HomePanelCommandDeps): void {
  const id = deps.context()?.conversationId;
  if (!id) return;
  const record = deps.known(id);
  const suggestion = record
    ? suggestedActionFor(record)
    : { kind: 'reply' as const, label: 'Reply', isDone: false };
  if (suggestion.kind === 'done') {
    runDone(deps, id, record);
    return;
  }
  if (suggestion.kind === 'link' && suggestion.url && deps.openLink) {
    deps.openLink(suggestion.url);
    return;
  }
  if (
    suggestion.kind === 'attachment' ||
    suggestion.kind === 'calendar' ||
    suggestion.kind === 'link'
  ) {
    deps.open(id, 'open');
    return;
  }
  deps.open(id, suggestion.kind === 'nudge' ? NUDGE : REPLY);
}

function askBulkTrash(deps: HomePanelCommandDeps): void {
  const selected = deps.context()?.selectedIds;
  if (!selected || selected.length === 0) return;
  const ids = [...new Set(selected)];
  deps.setConfirmation({ kind: 'trashPicked', ids, count: ids.length });
}

/** Panel-owned command IDs forwarded from shell shortcuts; section jumps map to Home's manifest IDs. */
const PANEL_FORWARDED_COMMANDS: readonly (readonly [string, string])[] = [
  ['list.down', 'list.down'],
  ['list.up', 'list.up'],
  ['mail.open', 'mail.open'],
  ['mail.done', 'mail.done'],
  ['mail.later', 'mail.later'],
  ['mail.toggleRead', 'mail.toggleRead'],
  ['mail.why', 'mail.why'],
  ['mail.laneUp', 'mail.laneUp'],
  ['mail.laneDown', 'mail.laneDown'],
  ['list.select', 'list.select'],
  ['list.selectRange', 'list.selectRange'],
  ['list.selectAll', 'list.selectAll'],
  ['list.nextSection', 'nextSection'],
  ['list.previousSection', 'previousSection'],
];

export function createHomePanelCommands(deps: HomePanelCommandDeps): HomePanelCommands {
  const hasFocused = () => Boolean(deps.context()?.conversationId);
  const hasSelected = () => Boolean(deps.context()?.selectedIds?.length);
  const canForwardToPanel = () =>
    deps.context() === null && Boolean(deps.panelCommand) && (deps.panelReady?.() ?? true);
  const canRunOrForward = () => hasFocused() || canForwardToPanel();
  const withFocused = (run: (id: ThreadId) => void) => () => {
    const id = deps.context()?.conversationId;
    if (id) run(id);
  };
  const withFocusedOrPanel = (command: string, run: (id: ThreadId) => void) => () => {
    const id = deps.context()?.conversationId;
    if (id) run(id);
    else if (canForwardToPanel()) deps.panelCommand?.(command);
  };

  const forwardedHandlers: CommandHandlerTable = Object.fromEntries(
    PANEL_FORWARDED_COMMANDS.map(([id, target]) => [
      id,
      { when: canForwardToPanel, run: () => deps.panelCommand?.(target) },
    ]),
  );

  const handlers: CommandHandlerTable = {
    ...forwardedHandlers,
    'mail.reply': {
      when: canRunOrForward,
      run: withFocusedOrPanel('mail.reply', id => deps.open(id, REPLY)),
    },
    'mail.replyAll': {
      when: canRunOrForward,
      run: withFocusedOrPanel('mail.replyAll', id => deps.open(id, REPLY_ALL)),
    },
    'mail.dictateReply': { when: hasFocused, run: withFocused(id => deps.open(id, DICTATE)) },
    'mail.forward': {
      when: canRunOrForward,
      run: withFocusedOrPanel('mail.forward', id => deps.forward(id)),
    },
    'mail.suggested': {
      when: canRunOrForward,
      run: () => {
        if (hasFocused()) runSuggested(deps);
        else if (canForwardToPanel()) deps.panelCommand?.('mail.suggested');
      },
      labelFor: () => {
        const id = deps.context()?.conversationId;
        const record = id ? deps.known(id) : undefined;
        return record ? panelSuggestedLabel(record) : undefined;
      },
    },
    'mail.trash': {
      when: () => hasSelected() || canForwardToPanel(),
      run: () => {
        if (hasSelected()) askBulkTrash(deps);
        else if (canForwardToPanel()) deps.panelCommand?.('mail.trash');
      },
    },
    'home.oneByOne': { run: () => deps.oneByOne() },
  };

  function confirmTrash(): void {
    const pending = deps.confirmation();
    deps.setConfirmation(null);
    if (!pending) return;
    const asked = pending.ids.filter(id => deps.known(id) !== undefined);
    if (asked.length === 0) return;
    const { opId, receipt } = deps.act(asked, { type: 'trash' });
    pushUndoToast(
      deps,
      opId,
      receipt,
      'trash',
      bulkMessage('trash', asked.length),
      'Couldn’t move it to Trash.',
    );
    deps.clearSelection();
  }

  function cancelTrash(): void {
    deps.setConfirmation(null);
  }

  return { handlers, confirmTrash, cancelTrash };
}
