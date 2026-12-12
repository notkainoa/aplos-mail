/**
 * Newsletters, Receipts and records and Everything else (RETHINK Part 2): the records in one section, newest first,
 * read through the shared record store (`api.record.home`, kept current by `subscribeRecords`). Arrows move the cursor,
 * Return opens the reader. Newsletters groups by sender, and each sender's header offers the reader's Unsubscribe.
 */
import { useEffect, useMemo, useState } from 'react';
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import {
  api,
  useAccounts,
  useRow,
  useSettings,
  type Account,
  type AccountId,
  type ThreadRow,
} from '../../data';
import { useSectionRecords, type RecordStore } from '../../data/records';
import {
  openCompose,
  pushToast,
  scrollTopOf,
  useCommandTarget,
  useRegisterCommands,
  useRestoreScroll,
  useReturnRestore,
  useReturnSource,
} from '../../shell';
import { ListBox, ListGroup, ListRow } from '../../ui/list';
import { Confirm } from '../../ui/surfaces';
import { densityOf, senderOf } from '../home/homeRows';
import {
  unsubscribeFailed,
  unsubscribeNotice,
  type UnsubscribeNotice,
} from '../reader/unsubscribe';
import type { OpenKind } from './listRows';
import { ListEmpty, ListFailed } from './ListStates';
import { Reopenable } from './Reopenable';
import {
  RECORD_VIEWS,
  drawnIds,
  recordCommandTarget,
  recordDomId,
  recordRowProps,
  senderGroups,
  stepCursor,
  type RecordView,
  type RecordViewId,
  type SenderGroup,
} from './recordRows';
import { useIdCursor, type IdCursor } from './useIdCursor';
import { useEmptyState } from './useMailList';

/** Props for `RecordScreen`. */
export interface RecordScreenProps {
  readonly view: RecordViewId;
  /** One account, or absent for All accounts. */
  readonly accountId?: AccountId;
  /** Open a thread in the reader. */
  readonly onOpen?: (id: string, kind: OpenKind, listIds?: readonly string[]) => void;
  /** The record store to read; the shared one by default. */
  readonly store?: RecordStore;
}

interface Drawn {
  readonly view: RecordView;
  readonly cursor: IdCursor;
  readonly density: ReturnType<typeof densityOf>;
  readonly accounts: readonly Account[];
  readonly open: (id: string) => void;
  readonly ask: (asking: Asking) => void;
}

function RecordRow({ drawn, record }: { readonly drawn: Drawn; readonly record: PanelRecord }) {
  const { cursor } = drawn;
  const id = record.conversationId;
  return (
    <ListRow
      {...recordRowProps(record, {
        view: drawn.view,
        density: drawn.density,
        accounts: drawn.accounts,
        cursor: cursor.key === id,
        // A click on the row the cursor is already on opens it; a click elsewhere only moves the cursor there.
        onSelect: () => (cursor.key === id ? drawn.open(id) : cursor.setCursor(id)),
        onOpen: () => drawn.open(id),
      })}
    />
  );
}

function say(notice: UnsubscribeNotice, row: ThreadRow): void {
  pushToast({
    id: `unsubscribe-${row.id}`,
    kind: 'info',
    message: notice.message,
    undoable: false,
  });
  if (notice.open) void api.shell.open({ url: notice.open }).catch(() => undefined);
  // A mailto never sends from here: the prepared email opens in a new message, from the account that got the mail.
  if (notice.compose) openCompose({ prefill: { accountId: row.accountId, ...notice.compose } });
}

/** The reader's Unsubscribe (`Unsubscribe/run` on the sender's newest thread), worded by the reader's own notices. */
export async function unsubscribeSender(row: ThreadRow): Promise<void> {
  const sender = senderOf(row);
  try {
    say(unsubscribeNotice(await api.unsubscribe.run({ threadId: row.id }), sender), row);
  } catch {
    say(unsubscribeFailed(sender), row);
  }
}

/** The sender whose Unsubscribe was pressed, until the Confirm answers. */
interface Asking {
  readonly row: ThreadRow;
  readonly label: string;
}

function SenderRows({
  drawn,
  group,
  index,
}: {
  readonly drawn: Drawn;
  readonly group: SenderGroup;
  readonly index: number;
}) {
  const newest = useRow('Thread', group.records[0]?.conversationId);
  const row = newest?.unsubscribe ? newest : undefined;
  return (
    <ListGroup
      header={{
        id: `${drawn.view.id}-sender-${index}`,
        label: group.label,
        variant: 'section',
        count: group.records.length,
        action: row
          ? { label: 'Unsubscribe', onSelect: () => drawn.ask({ row, label: group.label }) }
          : undefined,
      }}
    >
      {group.records.map(record => (
        <RecordRow key={record.conversationId} drawn={drawn} record={record} />
      ))}
    </ListGroup>
  );
}

function UnsubscribeConfirm({
  asking,
  onDone,
}: {
  readonly asking: Asking;
  readonly onDone: () => void;
}) {
  return (
    <Confirm
      presentation="dialog"
      destructive={false}
      question={`Unsubscribe from ${asking.label}?`}
      consequence="Aplos asks the sender to stop emailing you. Mail already here stays."
      confirmLabel="Unsubscribe"
      onConfirm={() => {
        onDone();
        void unsubscribeSender(asking.row);
      }}
      onCancel={onDone}
    />
  );
}

function Rows({
  drawn,
  records,
}: {
  readonly drawn: Drawn;
  readonly records: readonly PanelRecord[];
}) {
  if (!drawn.view.bySender)
    return records.map(record => (
      <RecordRow key={record.conversationId} drawn={drawn} record={record} />
    ));
  return senderGroups(records).map((group, index) => (
    <SenderRows key={group.key} drawn={drawn} group={group} index={index} />
  ));
}

function useRecordKeys(ids: readonly string[], cursor: IdCursor, open: (id: string) => void): void {
  const table = useMemo(() => {
    const move = (delta: 1 | -1) => cursor.setCursor(stepCursor(ids, cursor.key, delta));
    const openCursor = () => {
      if (cursor.key !== null) open(cursor.key);
    };
    return {
      'list.down': { run: () => move(1) },
      'list.up': { run: () => move(-1) },
      'mail.open': { run: openCursor },
      'mail.suggested': { run: openCursor },
    };
  }, [ids, cursor, open]);
  useRegisterCommands(table);
}

/** Keeps the cursor row in view as it moves. */
function useScrollToCursor(view: RecordView, key: string | null): void {
  useEffect(() => {
    if (key === null) return;
    document.getElementById(recordDomId(view, key))?.scrollIntoView?.({ block: 'nearest' });
  }, [view, key]);
}

/** Saves the view's place when a thread opens over it, and puts the scroll offset back when the reader closes. */
function useRecordReturn(
  view: RecordView,
  cursor: IdCursor,
  restore: ReturnType<typeof useReturnRestore>,
): void {
  const rowId = cursor.key === null ? null : recordDomId(view, cursor.key);
  useReturnSource(view.id, () => ({
    cursorId: cursor.key,
    order: cursor.ids,
    scrollTop: scrollTopOf(document.getElementById(rowId ?? '')),
  }));
  useRestoreScroll(restore, rowId);
}

function RecordBody({ view: id, accountId, onOpen, store }: RecordScreenProps) {
  const view = RECORD_VIEWS[id];
  const { status, records } = useSectionRecords(view.section, accountId, store);
  const accounts = useAccounts();
  const empty = useEmptyState(accountId);
  const ids = useMemo(() => drawnIds(view, records), [view, records]);
  const restore = useReturnRestore(view.id);
  const cursor = useIdCursor(ids, restore, status === 'ready');
  const density = densityOf(useSettings()?.ui.density);
  const open = useMemo(
    () => (conversationId: string) => onOpen?.(conversationId, 'thread', ids),
    [onOpen, ids],
  );
  const [asking, setAsking] = useState<Asking | null>(null);
  const cursorRecord = useMemo(
    () => (cursor.key === null ? undefined : records.find(r => r.conversationId === cursor.key)),
    [records, cursor.key],
  );
  useCommandTarget(useMemo(() => recordCommandTarget(cursorRecord), [cursorRecord]));
  useRecordKeys(ids, cursor, open);
  useScrollToCursor(view, cursor.key);
  useRecordReturn(view, cursor, restore);
  if (status === 'failed') return <ListFailed />;
  if (status === 'loading') return null;
  if (records.length === 0)
    return <ListEmpty text={view.empty} icon={view.emptyIcon} state={empty} />;
  const drawn: Drawn = { view, cursor, density, accounts, open, ask: setAsking };
  return (
    <div className="aplos-list-column" data-screen={view.id}>
      <ListBox
        binding={{
          id: view.id,
          label: view.name,
          activeDescendantId: cursor.key === null ? undefined : recordDomId(view, cursor.key),
        }}
      >
        <Rows drawn={drawn} records={records} />
      </ListBox>
      {asking ? <UnsubscribeConfirm asking={asking} onDone={() => setAsking(null)} /> : null}
    </div>
  );
}

export function RecordScreen(props: RecordScreenProps) {
  return (
    <Reopenable>
      <RecordBody {...props} />
    </Reopenable>
  );
}
