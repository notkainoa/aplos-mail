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
import { senderFields, type HomeActResult } from './homeCore';

export type PanelSuggestedKind = 'done' | 'nudge' | 'reply';

/** What Space does on a Home panel row (DESIGN §7.2): nudge on Waiting on, Done on Updates, Reply on Needs you / New people. */
export function panelSuggestedAction(record: PanelRecord): PanelSuggestedKind {
  if (record.section === 'waitingOn') return 'nudge';
  if (record.section === 'updates') return 'done';
  if (record.section === 'needsYou' || record.section === 'newPeople') return 'reply';
  return record.job === 'update' || record.job === 'record' || record.job === 'read'
    ? 'done'
    : 'reply';
}

/** Palette label for `mail.suggested` on a panel record. */
export function panelSuggestedLabel(record: PanelRecord): string {
  const action = panelSuggestedAction(record);
  if (action === 'done') return 'Mark done';
  const sender = senderOf(senderFields(record));
  return action === 'nudge' ? `Nudge ${sender}` : `Reply to ${sender}`;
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
  forward(id: ThreadId): void;
  oneByOne(): void;
  confirmation(): Confirmation | null;
  setConfirmation(next: Confirmation | null): void;
  /** Clears the panel's selection after bulk Trash is confirmed. */
  clearSelection(): void;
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
  const action = record ? panelSuggestedAction(record) : 'reply';
  if (action === 'done') {
    runDone(deps, id, record);
    return;
  }
  deps.open(id, action === 'nudge' ? NUDGE : REPLY);
}

function askBulkTrash(deps: HomePanelCommandDeps): void {
  const selected = deps.context()?.selectedIds;
  if (!selected || selected.length === 0) return;
  const ids = [...new Set(selected)];
  deps.setConfirmation({ kind: 'trashPicked', ids, count: ids.length });
}

export function createHomePanelCommands(deps: HomePanelCommandDeps): HomePanelCommands {
  const hasFocused = () => Boolean(deps.context()?.conversationId);
  const hasSelected = () => Boolean(deps.context()?.selectedIds?.length);
  const withFocused = (run: (id: ThreadId) => void) => () => {
    const id = deps.context()?.conversationId;
    if (id) run(id);
  };

  const handlers: CommandHandlerTable = {
    'mail.reply': { when: hasFocused, run: withFocused(id => deps.open(id, REPLY)) },
    'mail.replyAll': { when: hasFocused, run: withFocused(id => deps.open(id, REPLY_ALL)) },
    'mail.dictateReply': { when: hasFocused, run: withFocused(id => deps.open(id, DICTATE)) },
    'mail.forward': { when: hasFocused, run: withFocused(id => deps.forward(id)) },
    'mail.suggested': {
      when: hasFocused,
      run: () => runSuggested(deps),
      labelFor: () => {
        const id = deps.context()?.conversationId;
        const record = id ? deps.known(id) : undefined;
        return record ? panelSuggestedLabel(record) : undefined;
      },
    },
    'mail.trash': { when: hasSelected, run: () => askBulkTrash(deps) },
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
