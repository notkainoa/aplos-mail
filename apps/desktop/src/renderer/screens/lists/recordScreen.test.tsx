/**
 * The record views drawn on the stand-in engine, in node with no DOM: Newsletters groups by sender with the reader's
 * Unsubscribe on a sender that offers one, the other views list newest first, and Unsubscribe runs `Unsubscribe/run`
 * and says what happened. Records come from a fake store; threads from the fixture's demo mail.
 * Run: `cd apps/desktop && npx tsx --test src/renderer/screens/lists/recordScreen.test.tsx`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import { createFixtureEngine, defaultNow } from '@aplos/contract-fixture';
import { connectDataLayer } from '../../data/connect';
import { createManualScheduler, createManualTimers } from '../../data/scheduler';
import { harnessClock } from '../../data/clock';
import { setClock, type ThreadRow } from '../../data';
import type { RecordSnapshot, RecordStore } from '../../data/records';
import { getToasts, resetToasts } from '../../shell/store-toast';
import { ALL_CONFIG, viewSpecOf } from './listKinds';
import { RecordScreen, unsubscribeSender } from './RecordScreen';

const settle = async (flush: () => void) => {
  for (let i = 0; i < 20; i += 1) {
    flush();
    await new Promise(resolve => setImmediate(resolve));
  }
};

async function boot() {
  const engine = createFixtureEngine({ scenario: 'demo', clock: defaultNow });
  const scheduler = createManualScheduler();
  const { layer } = connectDataLayer({
    session: engine.connect(),
    scheduler,
    timers: createManualTimers(defaultNow),
  });
  const all = layer.windows.acquire(viewSpecOf(ALL_CONFIG));
  layer.session.want('accounts');
  layer.session.want('counts');
  layer.session.want('settings');
  setClock(harnessClock);
  await settle(() => scheduler.flush());
  const rows = [...all.snapshot().rows.values()] as ThreadRow[];
  return { rows, layer, flush: () => settle(() => scheduler.flush()) };
}

function recordOf(row: ThreadRow, section: string, date: number): PanelRecord {
  return {
    conversationId: row.id,
    accountId: row.accountId,
    decidedFrom: `${row.id}-m`,
    job: section === 'records' ? 'record' : 'read',
    kind: 'newsletter',
    section,
    treatment: 'line',
    short: 'A synthetic short line.',
    why: 'Synthetic.',
    sure: true,
    decidedBy: 'rule',
    decidedAt: 1,
    headers: {
      from: { name: row.fromName, address: row.participants[0]?.address },
      subject: row.subject,
      date,
      unread: false,
      messageCount: 1,
    },
  } as PanelRecord;
}

function fakeStore(records: readonly PanelRecord[]): RecordStore {
  const snapshot: RecordSnapshot = { status: 'ready', records };
  return { get: () => snapshot, subscribe: () => () => undefined };
}

const draw = (view: 'newsletters' | 'records' | 'everythingElse', store: RecordStore) =>
  renderToStaticMarkup(createElement(RecordScreen, { view, store }));

test('Newsletters groups by sender, newest first, with Unsubscribe only where the sender offers it', async () => {
  const { rows } = await boot();
  const digest = rows.find(row => row.unsubscribe);
  const plain = rows.find(row => !row.unsubscribe && row.fromName !== digest?.fromName);
  assert.ok(digest && plain, 'the demo has one sender with unsubscribe and one without');
  const html = draw(
    'newsletters',
    fakeStore([recordOf(plain, 'newsletters', 100), recordOf(digest, 'newsletters', 200)]),
  );
  assert.match(html, /aria-label="Newsletters"/);
  const first = html.indexOf(digest.fromName);
  const second = html.indexOf(plain.fromName);
  assert.ok(first >= 0 && second > first, 'the newest sender comes first');
  assert.equal(
    html.match(/>Unsubscribe</g)?.length,
    1,
    'one Unsubscribe, on the sender that offers it',
  );
  assert.match(html, new RegExp(digest.subject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('Receipts and records and Everything else list their section; an empty one says so', async () => {
  const { rows } = await boot();
  const [a, b] = rows;
  const store = fakeStore([recordOf(a!, 'records', 50), recordOf(b!, 'everythingElse', 60)]);
  const records = draw('records', store);
  assert.match(records, /aria-label="Receipts and records"/);
  assert.doesNotMatch(records, /Unsubscribe/, 'only Newsletters offers Unsubscribe');
  assert.ok(records.includes(a!.id) && !records.includes(b!.id));
  assert.match(draw('everythingElse', fakeStore([])), /Nothing else here/);
});

test('Unsubscribe runs the reader’s Unsubscribe/run and says what happened', async () => {
  const { rows } = await boot();
  const digest = rows.find(row => row.unsubscribe)!;
  resetToasts();
  await unsubscribeSender(digest);
  const toast = getToasts().at(-1);
  assert.match(toast?.message ?? '', /unsubscribed/i);
});

test('RecordScreen shows first-sync copy instead of empty copy while baseline is settling', async () => {
  const { layer } = await boot();
  layer.session.accounts = layer.session.accounts.map(account => ({
    ...account,
    baselineDoneAt: undefined,
  }));
  layer.emitter.emit();
  const html = draw('everythingElse', fakeStore([]));
  assert.match(html, /Your first mail is on its way/);
  assert.doesNotMatch(html, /Nothing else here/);
});
