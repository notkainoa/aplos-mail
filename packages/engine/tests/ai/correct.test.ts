import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type StorePort } from '../../src/store';
import { laneExtensions } from '../../src/index';
import {
  acceptOffer,
  correct,
  type BlockOffer,
  type BlockWriter,
  type Correction,
  type CorrectionResult,
} from '../../src/ai/impl/correct';
import type { RecordWrite } from '../../src/ai/record';
import type { BlockFile } from '../../src/blocks/types';
import { ACCOUNT, T0, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';

function withStore(fn: (store: StorePort) => void) {
  const file = tempDb();
  let tick = 0;
  const store = openStore(file.open(), {
    now: () => T0 + ++tick * 1000,
    extensions: laneExtensions(),
  });
  try {
    store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
    fn(store);
  } finally {
    store.close();
    file.cleanup();
  }
}

const COLS = `t.remote_id AS thread, r.decided_from, r.seen_upto, r.job, r.kind, r.section, r.treatment, r.short,
  r.facts_json, r.why, r.topics_json, r.confidence, r.sure, r.decided_by, r.model, r.decided_at`;
const recordOf = (store: StorePort, thread: string) =>
  store.read(q => {
    const row = q.get(
      `SELECT ${COLS} FROM thread_record r JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = ?`,
      thread,
    );
    return row && { ...row };
  });
const historyCount = (store: StorePort) =>
  store.read(q => Number(q.get('SELECT count(*) AS n FROM thread_record_history')?.n));

const SENDER = 'news@shop.example';
const newsletter = (id: string, thread: string, minutes: number) =>
  msg(id, thread, minutes, {
    from: { address: SENDER, name: 'Shop' },
    subject: 'The weekly digest',
    snippet: 'This edition: three essays for subscribers.',
    hdr: { bulk: true, list: true },
  });
const hide: Correction = {
  accountId: ACCOUNT,
  remoteThreadId: 't1',
  job: 'other',
  section: 'everythingElse',
  treatment: 'hidden',
};
const thinking = (decidedFrom: string, extra: Partial<RecordWrite> = {}): RecordWrite => ({
  kind: 'record',
  accountId: ACCOUNT,
  remoteThreadId: 't1',
  decidedFrom,
  job: 'read',
  section: 'newsletters',
  treatment: 'line',
  why: 'A newsletter you read.',
  sure: true,
  decidedBy: 'thinking',
  model: 'a-model',
  ...extra,
});

function fakeWriter() {
  const files: BlockFile[] = [];
  const undone: BlockFile[] = [];
  const writer: BlockWriter = {
    write: file => {
      files.push(file);
      return Promise.resolve({
        undo: () => {
          undone.push(file);
          return Promise.resolve();
        },
      });
    },
  };
  return { writer, files, undone };
}

test('a correction writes job, section and treatment at once and wins over a later facts or model decision', () =>
  withStore(store => {
    store.commit({ opId: 'p1', origin: 'sync', writes: [newsletter('m1', 't1', 1)] });
    assert.equal(recordOf(store, 't1')?.decided_by, 'facts');
    correct(store, 'fix', hide);
    const fixed = recordOf(store, 't1');
    assert.deepEqual(
      [fixed?.job, fixed?.section, fixed?.treatment, fixed?.decided_by, fixed?.decided_from],
      ['other', 'everythingElse', 'hidden', 'you', 'm1'],
    );
    assert.equal(historyCount(store), 1);
    store.commit({ opId: 'p2', origin: 'sync', writes: [newsletter('m2', 't1', 2)] });
    store.commit({ opId: 'model', origin: 'local', writes: [thinking('m2')] });
    store.commit({
      opId: 'decisions',
      origin: 'local',
      writes: [thinking('m2', { decidedBy: 'decisions', section: 'records' })],
    });
    assert.deepEqual(recordOf(store, 't1'), fixed);
    assert.equal(historyCount(store), 1);
  }));

function undoOf(result: CorrectionResult) {
  assert.ok(result.undo, 'a correction that changed the record has an undo');
  return result.undo;
}

test('undo is the inverse write: it puts back the record the correction replaced', () =>
  withStore(store => {
    store.commit({ opId: 'p1', origin: 'sync', writes: [newsletter('m1', 't1', 1)] });
    store.commit({ opId: 'model', origin: 'local', writes: [thinking('m1')] });
    const before = recordOf(store, 't1');
    const undo = undoOf(correct(store, 'fix', hide));
    assert.equal(recordOf(store, 't1')?.decided_by, 'you');
    store.commit({ opId: 'undo', origin: 'local', writes: [undo] });
    assert.deepEqual(recordOf(store, 't1'), before);
    const again = correct(store, 'fix-2', { ...hide, section: 'records' });
    store.commit({ opId: 'undo-2', origin: 'local', writes: [undoOf(again)] });
    assert.deepEqual(recordOf(store, 't1'), before);
  }));

test('replaying a correction or its undo changes nothing, and offers no undo of a later change', () =>
  withStore(store => {
    store.commit({ opId: 'p1', origin: 'sync', writes: [newsletter('m1', 't1', 1)] });
    const first = correct(store, 'fix', hide);
    const undo = undoOf(first);
    const fixed = recordOf(store, 't1');
    const nothing = { seq: first.seq, undo: null, offers: [] };
    assert.deepEqual(correct(store, 'fix', hide), nothing);
    assert.deepEqual(
      correct(store, 'again', hide),
      nothing,
      'the same correction again changes nothing',
    );
    assert.deepEqual(recordOf(store, 't1'), fixed);
    assert.equal(historyCount(store), 1);
    const later = correct(store, 'later', { ...hide, section: 'records' });
    assert.deepEqual(correct(store, 'fix', hide), { ...nothing, seq: first.seq });
    store.commit({ opId: 'undo-later', origin: 'local', writes: [undoOf(later)] });
    assert.deepEqual(recordOf(store, 't1'), fixed);
    store.commit({ opId: 'undo', origin: 'local', writes: [undo] });
    const restored = recordOf(store, 't1');
    const replay = store.commit({ opId: 'undo', origin: 'local', writes: [undo] });
    assert.equal(replay.replayed, true);
    assert.deepEqual(recordOf(store, 't1'), restored);
    assert.equal(historyCount(store), 4);
  }));

test('the offer for a sender: a section block for the move, a treatment block for the new shape', () =>
  withStore(store => {
    store.commit({ opId: 'p1', origin: 'sync', writes: [newsletter('m1', 't1', 1)] });
    const { offers } = correct(store, 'fix', hide);
    const match = { sender: SENDER };
    assert.deepEqual(offers, [
      { scope: 'sender', file: { kind: 'section', name: 'everythingElse', block: { match } } },
      {
        scope: 'sender',
        file: {
          kind: 'treatment',
          name: 'hidden-news-shop-example',
          block: { match, shape: 'hidden' },
        },
      },
    ] satisfies BlockOffer[]);
    const moved = correct(store, 'move', { ...hide, section: 'records' });
    assert.deepEqual(
      moved.offers.map(o => o.file.kind),
      ['section'],
      'only the part you changed is offered',
    );
  }));

test('the offer for a kind, and accepting one calls the writer once', async () => {
  const file = tempDb();
  let tick = 0;
  const store = openStore(file.open(), { now: () => T0 + ++tick, extensions: laneExtensions() });
  try {
    store.commit({ opId: 'setup', origin: 'sync', writes: [accountWrite, ...folderWrites] });
    store.commit({ opId: 'p1', origin: 'sync', writes: [newsletter('m1', 't1', 1)] });
    const facts = [{ name: 'arrival date', value: 'Friday' }];
    store.commit({
      opId: 'model',
      origin: 'local',
      writes: [thinking('m1', { job: 'record', mailKind: 'shipping', section: 'records', facts })],
    });
    const { offers } = correct(store, 'fix', {
      ...hide,
      job: 'record',
      section: 'records',
      treatment: 'brief',
    });
    const kind = offers.filter(o => o.scope === 'kind');
    assert.deepEqual(kind, [
      {
        scope: 'kind',
        file: {
          kind: 'treatment',
          name: 'brief-shipping',
          block: { match: { kind: 'shipping' }, shape: 'brief', facts: ['arrival date'] },
        },
      },
    ] satisfies BlockOffer[]);
    const fake = fakeWriter();
    const written = await acceptOffer(kind[0], fake.writer);
    assert.deepEqual(fake.files, [kind[0].file]);
    await written.undo();
    assert.deepEqual(fake.undone, [kind[0].file]);
    assert.equal(fake.files.length, 1);
  } finally {
    store.close();
    file.cleanup();
  }
});
