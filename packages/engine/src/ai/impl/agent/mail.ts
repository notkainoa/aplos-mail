import type { EngineServices } from '../../../runtime/services';
import type { StoreReader } from '../../../store/port';
import { splitId } from '../../../views/compile';
import { accountLabels, findSources, maskOwners, quoteText, type AccountRow } from '../ask';
import { allowedAccounts } from '../gate';
import type { IrreversibleOp } from './events';

/*
 * The agent's read-only view of the mail: the same retrieval, account gate and owner masking Ask uses, so a coding
 * agent reads no more than Aplos's own agent would. Nothing here writes.
 */

export interface MailHit {
  threadId: string;
  from: string;
  subject: string;
  date?: number;
  text: string;
}

/** What a card says about an action: the thing it is about and one plain detail; `null` when there is no such thing. */
export interface ActionSummary {
  target: string;
  detail: string;
}

export interface AgentMail {
  search(query: string): Promise<MailHit[]>;
  read(threadId: string): Promise<MailHit[]>;
  describe(action: IrreversibleOp): Promise<ActionSummary | null>;
}

const ACCOUNTS =
  "SELECT id, address, display_name FROM accounts WHERE status <> 'removing' ORDER BY created_at, id";

function hits(
  q: StoreReader,
  query: string,
  threadId: string | undefined,
  allowed: string[],
): MailHit[] {
  if (allowed.length === 0) return [];
  const sources = findSources(q, query, allowed, threadId, undefined);
  const { byAddress } = accountLabels(q.all<AccountRow>(ACCOUNTS), allowed);
  return sources.map(s => ({
    threadId: s.threadId,
    from:
      (s.fromAddr && byAddress.get(s.fromAddr.toLowerCase())) ??
      maskOwners(s.fromName ?? 'unknown', byAddress).slice(0, 200),
    subject: maskOwners(s.subject, byAddress).slice(0, 500),
    date: s.date,
    text: quoteText(s.text, byAddress),
  }));
}

function addresses(list: { address: string }[]): string {
  return list.map(a => a.address).join(', ');
}

function subjectOf(q: StoreReader, wire: string, allowed: string[]): string | null {
  const parts = splitId(q, wire);
  if (!parts || !allowed.includes(parts.accountId)) return null;
  const row = q.get<{ subject: string | null }>(
    'SELECT subject FROM threads WHERE account_id = ? AND remote_id = ?',
    parts.accountId,
    parts.remoteId,
  );
  return row ? row.subject || '(no subject)' : null;
}

type Recipients = {
  to?: { address: string }[];
  cc?: { address: string }[];
  bcc?: { address: string }[];
};

/** Every recipient the send would reach, To, Cc and Bcc. */
export function draftRecipients(draft: Recipients): string {
  const parts = [
    ['To', draft.to],
    ['Cc', draft.cc],
    ['Bcc', draft.bcc],
  ] as const;
  const named = parts
    .filter(([, list]) => list && list.length > 0)
    .map(([label, list]) => `${label} ${addresses(list!)}`);
  return named.length > 0 ? named.join('. ') : 'No recipients yet';
}

function draftSummary(q: StoreReader, draftId: string, allowed: string[]): ActionSummary | null {
  const row = q.get<{ data: string; account_id: string }>(
    'SELECT data, account_id FROM drafts WHERE id = ?',
    draftId,
  );
  if (!row || !allowed.includes(row.account_id)) return null;
  try {
    const draft = JSON.parse(row.data) as Recipients & { subject?: string; threadId?: string };
    if (typeof draft.threadId === 'string') {
      const threadParts = splitId(q, draft.threadId);
      if (!threadParts || !allowed.includes(threadParts.accountId)) return null;
    }
    return { target: draft.subject || '(no subject)', detail: draftRecipients(draft) };
  } catch {
    return null;
  }
}

function summary(q: StoreReader, action: IrreversibleOp, allowed: string[]): ActionSummary | null {
  if (action.op === 'send') return draftSummary(q, action.draftId, allowed);
  if (action.op === 'forward') {
    const subject = subjectOf(q, action.conversationId, allowed);
    return subject === null ? null : { target: subject, detail: `To ${addresses(action.to)}` };
  }
  if (action.op === 'deleteForever') {
    const subject = subjectOf(q, action.conversationId, allowed);
    return subject === null
      ? null
      : { target: subject, detail: 'Deleted for good, with every message in it' };
  }
  return null;
}

/** The question with the owner's own addresses swapped for their account labels, as Ask sends it. */
export async function maskQuestion(services: EngineServices, question: string): Promise<string> {
  const allowed = allowedAccounts(services).allowed;
  return services.store.read(q => {
    const { byAddress } = accountLabels(q.all<AccountRow>(ACCOUNTS), allowed);
    return maskOwners(question, byAddress);
  });
}

/** The agent's mail reads over the engine's store. */
export function storeMail(services: EngineServices): AgentMail {
  const allowed = () => allowedAccounts(services).allowed;
  return {
    search: async query => services.store.read(q => hits(q, query, undefined, allowed())),
    read: async threadId =>
      services.store.read(q =>
        hits(q, '', threadId, allowed()).filter(hit => hit.threadId === threadId),
      ),
    describe: async action => services.store.read(q => summary(q, action, allowed())),
  };
}
