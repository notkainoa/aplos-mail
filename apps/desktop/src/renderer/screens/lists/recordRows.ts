/**
 * The sidebar's record views as plain data (RETHINK Part 2): which section each one lists, its words, and the row a
 * record draws. Newsletters groups its records by sender, so each sender carries one Unsubscribe.
 */
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import { toIsoDateTime, type Account } from '../../data';
import type { Density, IconName, ListRowProps } from '../../ui/props';
import { accountMark } from '../home/homeRows';

export type RecordViewId = 'newsletters' | 'records' | 'everythingElse';

export interface RecordView {
  readonly id: RecordViewId;
  /** The record section it lists. */
  readonly section: string;
  /** The listbox's name and the loading line's noun. */
  readonly name: string;
  readonly empty: string;
  readonly emptyIcon: IconName;
  /** One group per sender, each with its Unsubscribe. */
  readonly bySender: boolean;
}

export const RECORD_VIEWS: Readonly<Record<RecordViewId, RecordView>> = {
  newsletters: {
    id: 'newsletters',
    section: 'newsletters',
    name: 'Newsletters',
    empty: 'No newsletters',
    emptyIcon: 'file-text',
    bySender: true,
  },
  records: {
    id: 'records',
    section: 'records',
    name: 'Receipts and records',
    empty: 'No receipts or records',
    emptyIcon: 'file-archive',
    bySender: false,
  },
  everythingElse: {
    id: 'everythingElse',
    section: 'everythingElse',
    name: 'Everything else',
    empty: 'Nothing else here',
    emptyIcon: 'more',
    bySender: false,
  },
};

export function isRecordView(screen: unknown): screen is RecordViewId {
  return typeof screen === 'string' && Object.hasOwn(RECORD_VIEWS, screen);
}

/** Who a record is from: the name, else the address. */
export function recordSender(record: PanelRecord): string {
  const { name, address } = record.headers.from;
  return name?.trim() || address?.trim() || 'No sender';
}

/** The option's DOM id. */
export function recordDomId(view: RecordView, conversationId: string): string {
  return `${view.id}-row-${conversationId}`;
}

export interface RecordRowContext {
  readonly view: RecordView;
  readonly density: Density;
  readonly cursor: boolean;
  readonly accounts?: readonly Account[];
  readonly onSelect: () => void;
  readonly onOpen: () => void;
}

/** The ListRow a record draws: its sender, subject and short summary, unread and date from the record's headers. */
export function recordRowProps(record: PanelRecord, context: RecordRowContext): ListRowProps {
  const { headers } = record;
  return {
    id: recordDomId(context.view, record.conversationId),
    layout: 'list',
    density: context.density,
    sender: recordSender(record),
    primary: headers.subject?.trim() || 'No subject',
    secondary: record.short,
    unread: headers.unread,
    date: toIsoDateTime(headers.date),
    account:
      context.accounts && context.accounts.length >= 2
        ? accountMark(record.accountId, context.accounts)
        : undefined,
    cursor: context.cursor,
    picked: false,
    picking: false,
    hoverActions: [],
    onSelect: context.onSelect,
    onOpen: context.onOpen,
    onAction: () => undefined,
  };
}

/** The command target for ⌘K ("For: <sender> · <subject>") when the cursor rests on a record row. */
export function recordCommandTarget(record: PanelRecord | undefined): {
  kind: 'thread';
  id: string;
  title: string;
  detail: string;
} | null {
  if (!record) return null;
  return {
    kind: 'thread',
    id: record.conversationId,
    title: recordSender(record),
    detail: record.headers.subject?.trim() || 'No subject',
  };
}

/** One sender's newsletters, newest first. */
export interface SenderGroup {
  readonly key: string;
  readonly label: string;
  readonly records: readonly PanelRecord[];
}

const senderKey = (record: PanelRecord) =>
  (record.headers.from.address?.trim() || recordSender(record)).trim().toLowerCase();

/** Records grouped by sender address, senders in the order of their newest record. */
export function senderGroups(records: readonly PanelRecord[]): SenderGroup[] {
  const groups = new Map<string, PanelRecord[]>();
  for (const record of records) {
    const key = senderKey(record);
    const list = groups.get(key);
    if (list) list.push(record);
    else groups.set(key, [record]);
  }
  return [...groups].map(([key, list]) => ({ key, label: recordSender(list[0]!), records: list }));
}

/** The ids in the order the screen draws them. */
export function drawnIds(view: RecordView, records: readonly PanelRecord[]): string[] {
  const ordered = view.bySender ? senderGroups(records).flatMap(g => g.records) : records;
  return ordered.map(record => record.conversationId);
}

/** The id one step from `key` in `ids`, held at either end; the first id when nothing is under the cursor. */
export function stepCursor(
  ids: readonly string[],
  key: string | null,
  delta: 1 | -1,
): string | null {
  if (ids.length === 0) return null;
  const at = key === null ? -1 : ids.indexOf(key);
  if (at < 0) return ids[0]!;
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))]!;
}
