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
import { recipientsFit, type PanelAsk, type PanelAskOp } from './confirm';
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
export const NO_MESSAGE = 'That conversation has no message to forward. Nothing was sent.';
export const NO_DELETE_YET = "Aplos can't delete forever yet. Nothing was deleted.";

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

export function isIrreversible(action: PanelAction): action is IrreversibleAction {
  return action.op === 'send' || action.op === 'forward' || action.op === 'deleteForever';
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

async function send(
  ports: IrreversiblePorts,
  panel: string,
  opId: string,
  draftId: string,
): Promise<PanelAnswer> {
  const draft = await ports.draft(draftId);
  if (!draft) return { ok: false, reason: NO_DRAFT };
  const to = [...draft.to, ...draft.cc, ...draft.bcc].map(address => address.address);
  if (!recipientsFit(to)) return { ok: false, reason: TOO_MANY.send };
  if (!(await ports.ask({ op: 'send', panel, subject: draft.subject, to })))
    return { ok: false, reason: DECLINED.send };
  const key = await approvalKey(draft.id, String(draft.revision));
  await ports.send(`${opId}-send-${key}`, draft.id, draft.revision);
  return { ok: true };
}

async function forward(
  ports: IrreversiblePorts,
  panel: string,
  opId: string,
  action: Extract<IrreversibleAction, { op: 'forward' }>,
): Promise<PanelAnswer> {
  const message = await latestMessage(ports, action.conversationId);
  if (!message) return { ok: false, reason: NO_MESSAGE };
  const to = action.to.map(address => address.address);
  if (!recipientsFit(to)) return { ok: false, reason: TOO_MANY.forward };
  if (!(await ports.ask({ op: 'forward', panel, subject: message.subject, to })))
    return { ok: false, reason: DECLINED.forward };
  const text = await ports.body(message.id).catch(() => message.snippet);
  const key = await approvalKey(action.conversationId, message.id, ...to);
  const draft = await ports.saveDraft(
    `${opId}-draft-${key}`,
    forwardFields(message, text, action.to),
  );
  await ports.send(`${opId}-send-${key}`, draft.id, draft.revision);
  return { ok: true };
}

async function deleteForever(
  ports: IrreversiblePorts,
  panel: string,
  conversationId: string,
): Promise<PanelAnswer> {
  const record = await ports.get(conversationId);
  const subject = record.headers.subject;
  if (!(await ports.ask({ op: 'deleteForever', panel, subject, to: [] })))
    return { ok: false, reason: DECLINED.deleteForever };
  return { ok: false, reason: NO_DELETE_YET };
}

/** Asks you, then performs. `opId` is the engine id for this proposal (a retry keeps it). */
export function performIrreversible(
  ports: IrreversiblePorts,
  panel: string,
  opId: string,
  action: IrreversibleAction,
): Promise<PanelAnswer> {
  if (action.op === 'send') return send(ports, panel, opId, action.draftId);
  if (action.op === 'forward') return forward(ports, panel, opId, action);
  return deleteForever(ports, panel, action.conversationId);
}
