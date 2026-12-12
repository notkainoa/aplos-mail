/**
 * The record views' rows (Newsletters, Receipts and records, Everything else): a record drawn as a ListRow, sender
 * groups for Newsletters and the cursor's walk. Run: `cd apps/desktop && npx tsx --test src/renderer/screens/lists/recordRows.test.ts`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import type { Account } from '../../data';
import {
  RECORD_VIEWS,
  drawnIds,
  isRecordView,
  recordCommandTarget,
  recordRowProps,
  recordSender,
  senderGroups,
  stepCursor,
} from './recordRows';

function rec(id: string, from: { name?: string; address?: string }, date: number): PanelRecord {
  return {
    conversationId: id,
    accountId: 'acct-a',
    decidedFrom: `${id}-m`,
    job: 'read',
    kind: 'newsletter',
    section: 'newsletters',
    treatment: 'line',
    short: 'This week in synthetic news.',
    why: 'Synthetic.',
    sure: true,
    decidedBy: 'rule',
    decidedAt: 1,
    headers: { from, subject: `Issue ${id}`, date, unread: id === 'a1', messageCount: 1 },
  } as PanelRecord;
}

const a1 = rec('a1', { name: 'Weekly Brief', address: 'brief@news.example' }, 300);
const b1 = rec('b1', { address: 'digest@letters.example' }, 200);
const a2 = rec('a2', { name: 'Weekly Brief', address: 'BRIEF@news.example' }, 100);

test('the three record views are the RETHINK sidebar sections', () => {
  assert.deepEqual(
    Object.values(RECORD_VIEWS).map(v => [v.id, v.section, v.name]),
    [
      ['newsletters', 'newsletters', 'Newsletters'],
      ['records', 'records', 'Receipts and records'],
      ['everythingElse', 'everythingElse', 'Everything else'],
    ],
  );
  assert.equal(isRecordView('newsletters'), true);
  assert.equal(isRecordView('all'), false);
  assert.equal(isRecordView({ label: 'Newsletters' }), false);
});

test('a record row shows sender, subject, the short line and unread', () => {
  const row = recordRowProps(a1, {
    view: RECORD_VIEWS.newsletters,
    density: 'comfortable',
    cursor: true,
    onSelect: () => undefined,
    onOpen: () => undefined,
  });
  assert.equal(row.sender, 'Weekly Brief');
  assert.equal(row.primary, 'Issue a1');
  assert.equal(row.secondary, 'This week in synthetic news.');
  assert.equal(row.unread, true);
  assert.equal(row.cursor, true);
  assert.equal(recordSender(b1), 'digest@letters.example', 'no name falls back to the address');
});

test('Newsletters groups by sender address, case-blind, newest sender first', () => {
  const groups = senderGroups([a1, b1, a2]);
  assert.deepEqual(
    groups.map(g => [g.label, g.records.map(r => r.conversationId)]),
    [
      ['Weekly Brief', ['a1', 'a2']],
      ['digest@letters.example', ['b1']],
    ],
  );
  assert.deepEqual(drawnIds(RECORD_VIEWS.newsletters, [a1, b1, a2]), ['a1', 'a2', 'b1']);
  assert.deepEqual(drawnIds(RECORD_VIEWS.records, [a1, b1, a2]), ['a1', 'b1', 'a2']);
});

test('the cursor walks the drawn order and stops at the ends', () => {
  const ids = ['a1', 'a2', 'b1'];
  assert.equal(stepCursor(ids, null, 1), 'a1');
  assert.equal(stepCursor(ids, 'a1', 1), 'a2');
  assert.equal(stepCursor(ids, 'b1', 1), 'b1');
  assert.equal(stepCursor(ids, 'a1', -1), 'a1');
  assert.equal(stepCursor([], null, 1), null);
});

test('recordRowProps uses "No subject", attaches account label with 2+ accounts, and recordCommandTarget formats ⌘K context', () => {
  const blankSubject: PanelRecord = {
    ...a1,
    headers: { ...a1.headers, subject: '   ' },
  };
  const work = { id: 'acct-a', address: 'alex@studio.example', name: 'Work' } as Account;
  const personal = { id: 'acct-b', address: 'alex@home.example', name: 'Personal' } as Account;
  const single = recordRowProps(blankSubject, {
    view: RECORD_VIEWS.records,
    density: 'comfortable',
    cursor: false,
    accounts: [work],
    onSelect: () => undefined,
    onOpen: () => undefined,
  });
  assert.equal(single.primary, 'No subject');
  assert.equal(single.account, undefined, 'one account shows no row account tooltip');

  const multi = recordRowProps(blankSubject, {
    view: RECORD_VIEWS.records,
    density: 'comfortable',
    cursor: false,
    accounts: [work, personal],
    onSelect: () => undefined,
    onOpen: () => undefined,
  });
  assert.deepEqual(multi.account, { label: 'alex@studio.example' });
  assert.deepEqual(recordCommandTarget(blankSubject), {
    kind: 'thread',
    id: 'a1',
    title: 'Weekly Brief',
    detail: 'No subject',
  });
  assert.equal(recordCommandTarget(undefined), null);
});

test('senderGroups keeps distinct senders apart when address is empty or whitespace', () => {
  const first = rec('n1', { name: 'Alpha News', address: '' }, 200);
  const second = rec('n2', { name: 'Beta Digest', address: '   ' }, 100);
  const groups = senderGroups([first, second]);
  assert.deepEqual(
    groups.map(g => [g.label, g.records.map(r => r.conversationId)]),
    [
      ['Alpha News', ['n1']],
      ['Beta Digest', ['n2']],
    ],
  );
});
