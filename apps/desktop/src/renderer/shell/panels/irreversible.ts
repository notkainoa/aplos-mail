/**
 * A panel's send, forward or delete forever in the running app. The wall has already refused a panel whose grant
 * doesn't list the action; here the core asks you on its own card first, naming every recipient, and performs it only
 * after your yes. A send is `Submission/set` on the draft's current revision. A forward is a fresh forward draft of the
 * conversation's latest message (seeded the way compose seeds one), then sent. The engine has no delete forever yet,
 * so after your yes it says so and deletes nothing. Engine op ids carry a key of what you approved, so a Retry that
 * changes the draft, message or recipients can never replay an earlier write.
 */
import type { PanelAction, PanelRecord } from '@aplos/contract/panels/protocol';
import type { Draft, DraftFields, Message } from '../../data';
import { forwardBody, forwardSubject } from '../../screens/compose/model/forwardSeed';
import { textToHtml } from '../../screens/compose/model/fields';
import { attachmentsFit, recipientsFit, type PanelAsk, type PanelAskOp } from './confirm';
import type { PanelAnswer } from './wall';

export type IrreversibleAction = Extract<PanelAction, { op: PanelAskOp }>;

/** Too many recipients to name on the card, so the core won't ask. */
export const TOO_MANY = {
  send: 'Too many recipients to show on one card, so nothing was sent. Send it from the draft instead.',
  forward:
    'Too many recipients to show on one card, so nothing was forwarded. Forward it from the conversation instead.',
} as const;

export const DECLINED: Readonly<Record<PanelAskOp, string>> = {
  send: 'You said no. Nothing was sent.',
  forward: 'You said no. Nothing was forwarded.',
  deleteForever: 'You said no. Nothing was deleted.',
};
export const NO_DRAFT = "That draft isn't in Aplos. Nothing was sent.";
export const NO_RECIPIENTS = 'That draft has no recipients. Nothing was sent.';
export const DRAFT_CHANGED = 'That draft changed before you confirmed. Nothing was sent.';
export const NO_MESSAGE = 'That conversation has no message to forward. Nothing was sent.';
export const NO_DELETE_YET = "Aplos can't delete forever yet. Nothing was deleted.";
export const TOO_MANY_ATTACHMENTS =
  'Too many attachments to show on one card, so nothing was sent. Send it from the draft instead.';
export const OUTSIDE_SCOPE = "That conversation isn't in this panel's mail.";
export const UNSUPPORTED_IRREVERSIBLE = "This panel can't do that.";

/** Optional scope and ownership guards enforced before and after owner confirmation. */
export interface IrreversibleScope {
  /** Unique panel manifest name, so cancellation targets only this panel's cards. */
  readonly panelId?: string;
  /** Checks that a conversation is currently inside the panel's grant. */
  readonly isConversationAllowed?: (conversationId: string) => Promise<boolean>;
  /** Checks that a draft is owned by this panel/caller. */
  readonly isDraftOwned?: (draftId: string) => boolean;
  /** Called after a panel creates a draft (such as a forward draft) so ownership is recorded. */
  readonly onDraftCreated?: (draftId: string) => void;
}

/** What the irreversible path needs from the data layer and the shell; tests pass fakes. */
export interface IrreversiblePorts {
  ask(ask: PanelAsk): Promise<boolean>;
  get(conversationId: string): Promise<PanelRecord>;
  draft(id: string): Promise<Draft | undefined>;
  messageIds(conversationId: string): Promise<readonly string[]>;
  messages(ids: readonly string[]): Promise<readonly Message[]>;
  body(messageId: string): Promise<string>;
  saveDraft(opId: string, fields: DraftFields): Promise<Draft>;
  send(opId: string, draftId: string, revision: number): Promise<unknown>;
}

const IRREVERSIBLE_OPS = new Set<string>(['send', 'forward', 'deleteForever']);

export function isIrreversible(action: PanelAction): action is IrreversibleAction {
  return typeof action.op === 'string' && IRREVERSIBLE_OPS.has(action.op);
}

async function latestMessage(ports: IrreversiblePorts, conversationId: string) {
  const ids = await ports.messageIds(conversationId);
  const last = ids[ids.length - 1];
  if (last === undefined) return undefined;
  const [message] = await ports.messages([last]);
  return message;
}

/** A short key of what the card showed, so different approvals never share an engine op id. */
export async function approvalKey(...parts: readonly string[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

function recipientsOfDraft(draft: Draft): string[] {
  return [...draft.to, ...draft.cc, ...draft.bcc].map(address => address.address);
}

function attachmentNamesOf(draft: Draft): string[] {
  return (draft.attachments ?? []).map(attachment => attachment.name);
}

function attachmentFingerprint(draft: Draft): string {
  const items = (draft.attachments ?? []).map(attachment => ({
    id: attachment.id,
    name: attachment.name,
    size: attachment.size,
    blobId: attachment.blobId ?? null,
    source: attachment.source ?? null,
  }));
  return JSON.stringify(items);
}

function sanitizeAddresses(
  list: Extract<IrreversibleAction, { op: 'forward' }>['to'],
): DraftFields['to'] {
  return list.map(entry =>
    entry.name === undefined
      ? { address: entry.address }
      : { name: entry.name, address: entry.address },
  );
}

function forwardFields(message: Message, text: string, to: DraftFields['to']): DraftFields {
  return {
    accountId: message.accountId,
    mode: 'forward',
    replyToMessageId: message.id,
    to: [...to],
    cc: [],
    bcc: [],
    subject: forwardSubject(message.subject),
    html: textToHtml(forwardBody(message, text)),
    attachments: [],
    signature: false,
  };
}

async function draftInScope(draft: Draft, scope: IrreversibleScope | undefined): Promise<boolean> {
  if (!scope) return true;
  if (scope.isDraftOwned && !scope.isDraftOwned(draft.id)) return false;
  if (draft.threadId !== undefined && scope.isConversationAllowed) {
    return scope.isConversationAllowed(draft.threadId);
  }
  return true;
}

async function send(
  ports: IrreversiblePorts,
  panel: string,
  opId: string,
  draftId: string,
  scope?: IrreversibleScope,
): Promise<PanelAnswer> {
  if (scope?.isDraftOwned && !scope.isDraftOwned(draftId)) return { ok: false, reason: NO_DRAFT };
  const draft = await ports.draft(draftId);
  if (!draft) return { ok: false, reason: NO_DRAFT };
  if (!(await draftInScope(draft, scope))) return { ok: false, reason: OUTSIDE_SCOPE };
  const to = recipientsOfDraft(draft);
  if (to.length === 0) return { ok: false, reason: NO_RECIPIENTS };
  if (!recipientsFit(to)) return { ok: false, reason: TOO_MANY.send };
  const attachments = attachmentNamesOf(draft);
  if (!attachmentsFit(attachments)) return { ok: false, reason: TOO_MANY_ATTACHMENTS };
  const attachFp = attachmentFingerprint(draft);
  const ask: PanelAsk = {
    op: 'send',
    panel,
    subject: draft.subject,
    to,
    ...(scope?.panelId !== undefined ? { panelId: scope.panelId } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
  };
  if (!(await ports.ask(ask))) return { ok: false, reason: DECLINED.send };
  // Re-verify ownership, grant scope, revision, recipients and attachments after confirmation.
  const current = await ports.draft(draftId);
  if (!current || !(await draftInScope(current, scope)))
    return { ok: false, reason: DRAFT_CHANGED };
  const currentTo = recipientsOfDraft(current);
  if (
    current.revision !== draft.revision ||
    current.subject !== draft.subject ||
    JSON.stringify(currentTo) !== JSON.stringify(to) ||
    attachmentFingerprint(current) !== attachFp
  ) {
    return { ok: false, reason: DRAFT_CHANGED };
  }
  const key = await approvalKey(draft.id, String(draft.revision), draft.subject, ...to, attachFp);
  await ports.send(`${opId}-send-${key}`, draft.id, draft.revision);
  return { ok: true };
}

async function forward(
  ports: IrreversiblePorts,
  panel: string,
  opId: string,
  action: Extract<IrreversibleAction, { op: 'forward' }>,
  scope?: IrreversibleScope,
): Promise<PanelAnswer> {
  if (scope?.isConversationAllowed && !(await scope.isConversationAllowed(action.conversationId))) {
    return { ok: false, reason: OUTSIDE_SCOPE };
  }
  const message = await latestMessage(ports, action.conversationId);
  if (!message) return { ok: false, reason: NO_MESSAGE };
  const cleanTo = sanitizeAddresses(action.to);
  const to = cleanTo.map(address => address.address);
  if (to.length === 0) return { ok: false, reason: NO_RECIPIENTS };
  if (!recipientsFit(to)) return { ok: false, reason: TOO_MANY.forward };
  const ask: PanelAsk = {
    op: 'forward',
    panel,
    subject: message.subject,
    to,
    ...(scope?.panelId !== undefined ? { panelId: scope.panelId } : {}),
  };
  if (!(await ports.ask(ask))) return { ok: false, reason: DECLINED.forward };
  // Re-verify the conversation is still inside this panel's grant after owner confirmation.
  if (scope?.isConversationAllowed && !(await scope.isConversationAllowed(action.conversationId))) {
    return { ok: false, reason: OUTSIDE_SCOPE };
  }
  const text = await ports.body(message.id).catch(() => message.snippet);
  const key = await approvalKey(action.conversationId, message.id, ...to);
  const draft = await ports.saveDraft(
    `${opId}-draft-${key}`,
    forwardFields(message, text, cleanTo),
  );
  scope?.onDraftCreated?.(draft.id);
  await ports.send(`${opId}-send-${key}`, draft.id, draft.revision);
  return { ok: true };
}

async function deleteForever(
  ports: IrreversiblePorts,
  panel: string,
  conversationId: string,
  scope?: IrreversibleScope,
): Promise<PanelAnswer> {
  if (scope?.isConversationAllowed && !(await scope.isConversationAllowed(conversationId))) {
    return { ok: false, reason: OUTSIDE_SCOPE };
  }
  const record = await ports.get(conversationId);
  const subject = record.headers.subject;
  const ask: PanelAsk = {
    op: 'deleteForever',
    panel,
    subject,
    to: [],
    ...(scope?.panelId !== undefined ? { panelId: scope.panelId } : {}),
  };
  if (!(await ports.ask(ask))) return { ok: false, reason: DECLINED.deleteForever };
  if (scope?.isConversationAllowed && !(await scope.isConversationAllowed(conversationId))) {
    return { ok: false, reason: OUTSIDE_SCOPE };
  }
  return { ok: false, reason: NO_DELETE_YET };
}

type IrreversibleRunner = (
  ports: IrreversiblePorts,
  panel: string,
  opId: string,
  action: IrreversibleAction,
  scope?: IrreversibleScope,
) => Promise<PanelAnswer>;

const IRREVERSIBLE_HANDLERS = new Map<string, IrreversibleRunner>([
  [
    'send',
    (ports, panel, opId, action, scope) =>
      action.op === 'send'
        ? send(ports, panel, opId, action.draftId, scope)
        : Promise.resolve({ ok: false, reason: UNSUPPORTED_IRREVERSIBLE }),
  ],
  [
    'forward',
    (ports, panel, opId, action, scope) =>
      action.op === 'forward'
        ? forward(ports, panel, opId, action, scope)
        : Promise.resolve({ ok: false, reason: UNSUPPORTED_IRREVERSIBLE }),
  ],
  [
    'deleteForever',
    (ports, panel, _opId, action, scope) =>
      action.op === 'deleteForever'
        ? deleteForever(ports, panel, action.conversationId, scope)
        : Promise.resolve({ ok: false, reason: UNSUPPORTED_IRREVERSIBLE }),
  ],
]);

/** Asks you, then performs. `opId` is the engine id for this proposal (a retry keeps it). */
export function performIrreversible(
  ports: IrreversiblePorts,
  panel: string,
  opId: string,
  action: IrreversibleAction,
  scope?: IrreversibleScope,
): Promise<PanelAnswer> {
  const runner = typeof action.op === 'string' ? IRREVERSIBLE_HANDLERS.get(action.op) : undefined;
  if (!runner) return Promise.resolve({ ok: false, reason: UNSUPPORTED_IRREVERSIBLE });
  return runner(ports, panel, opId, action, scope);
}
